import { guard, run, body, isTeacher, makeSession, sql, allResults } from '../core.js';

/*
  قانون البيانات: لا تُفقد أي معلومة.
  1) كل كتابة تحمل رقم النسخة التي بُنيت عليها (baseVer). إن كان على الخادم أحدث منها تُرفض ولا يُكتب فوقها.
  2) قبل أي كتابة تُحفظ نسخة من بيانات الخادم في السجل: كل 10 دقائق، أو فوراً إن كانت الكتابة ستُنقص البيانات.
  3) البيانات المرفوضة بسبب التعارض تُحفظ في السجل أيضاً، فلا يضيع ما كتبه المدرّس.
  4) نتائج الطلاب المحذوفة تنتقل إلى سلة ولا تُمحى.
*/
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'PUT'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res); // تمديد الجلسة مع كل استخدام

  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const [row, results] = await Promise.all([q`SELECT data, ver FROM app_data WHERE id = 1`, allResults()]);
      const d = row[0] ? row[0].data : null;
      if (d) d.results = results;
      return res.status(200).json({ data: d, ver: row[0] ? row[0].ver : 0 });
    }

    const b = body(req), d = b.data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.teachers) || !Array.isArray(d.students)) return res.status(400).json({ error: 'بيانات غير صالحة' });
    // صفحة قديمة مفتوحة من قبل التحديث لا يُسمح لها بالكتابة
    if (!Number.isInteger(b.baseVer)) return res.status(426).json({ error: 'هذه الصفحة من نسخة قديمة — أعد تحميلها (F5)', code: 'old_client' });

    const clean = { ...d, results: [], teachers: d.teachers.map(({ password, ...t }) => t) };
    const json = JSON.stringify(clean);
    if (json.length > 4_000_000) return res.status(413).json({ error: 'حجم البيانات كبير جداً' });

    // نسخة احتياطية تلقائية لبيانات الخادم قبل الكتابة
    const reason = b.archive ? 'override' : 'auto';
    await q`INSERT INTO app_history (data, reason)
            SELECT data, ${reason} FROM app_data WHERE id = 1 AND (
              ${!!b.archive}
              OR NOT EXISTS (SELECT 1 FROM app_history WHERE created_at > now() - interval '10 minutes')
              OR octet_length(data::text) > octet_length(${json}::jsonb::text) + 40)`;

    let up = await q`UPDATE app_data SET data = ${json}::jsonb, ver = ver + 1, updated_at = now() WHERE id = 1 AND ver = ${b.baseVer} RETURNING ver`;
    if (!up.length) {
      const cur = await q`SELECT data, ver FROM app_data WHERE id = 1`;
      if (!cur.length && b.baseVer === 0) up = await q`INSERT INTO app_data (id, data, ver) VALUES (1, ${json}::jsonb, 1) ON CONFLICT (id) DO NOTHING RETURNING ver`;
      if (!up.length) {
        // تعارض: الخادم فيه نسخة أحدث. نحفظ ما أرسله المدرّس في السجل ولا نكتب فوق الخادم
        await q`INSERT INTO app_history (data, reason) VALUES (${json}::jsonb, 'conflict-local')`;
        const now = await q`SELECT data, ver FROM app_data WHERE id = 1`;
        const sd = now[0] ? now[0].data : null; if (sd) sd.results = await allResults();
        return res.status(409).json({ error: 'conflict', data: sd, ver: now[0] ? now[0].ver : 0 });
      }
    }

    // حذف نتائج قرر المدرّس حذفها: تنتقل إلى السلة
    const keep = new Set((Array.isArray(d.results) ? d.results : []).map(r => r && r.id));
    const known = (Array.isArray(b.knownResultIds) ? b.knownResultIds : []).filter(x => typeof x === 'string');
    const del = known.filter(id => !keep.has(id));
    if (del.length) {
      // صفحة قديمة لم تُحدَّث (بدون kv): نتيجة عمرها أقل من دقيقتين لا تُحذف (قد تكون وصلت أثناء الحفظ)
      const fresh = b.kv >= 2 ? 0 : 120;
      const gone = await q`WITH g AS (DELETE FROM results WHERE id = ANY(${del}) AND created_at < now() - make_interval(secs => ${fresh}) RETURNING *)
                           INSERT INTO results_trash (id, student_id, exam_id, data) SELECT id, student_id, exam_id, data FROM g RETURNING student_id, exam_id`;
      for (const g of gone) await q`DELETE FROM attempts WHERE student_id = ${g.student_id} AND exam_id = ${g.exam_id}`;
    }

    // تنظيف السجل: آخر 200 نسخة + نسخة واحدة لكل يوم تبقى دائماً
    if (Math.random() < 0.05) await q`DELETE FROM app_history WHERE id NOT IN (SELECT id FROM app_history ORDER BY id DESC LIMIT 200)
                                        AND id NOT IN (SELECT max(id) FROM app_history GROUP BY created_at::date)`;

    res.status(200).json({ ok: true, ver: up[0].ver, results: await allResults() });
  });
}
