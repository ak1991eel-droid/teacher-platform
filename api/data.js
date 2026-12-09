import { guard, run, body, isTeacher, makeSession, sql, loadData, allResults } from '../lib/core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'PUT'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res); // تمديد الجلسة مع كل استخدام

  await run(res, async () => {
    if (req.method === 'GET') {
      const [d, results] = await Promise.all([loadData(), allResults()]);
      if (d) d.results = results;
      return res.status(200).json({ data: d });
    }

    // PUT: حفظ بيانات المدرّس
    const b = body(req), d = b.data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.teachers)) return res.status(400).json({ error: 'بيانات غير صالحة' });

    // النتائج تُدار من الخادم فقط: النتيجة التي يعرفها المدرّس وحذفها تُحذف، ونتائج الطلاب الجديدة تبقى
    const keep = new Set((Array.isArray(d.results) ? d.results : []).map(r => r && r.id));
    const known = (Array.isArray(b.knownResultIds) ? b.knownResultIds : []).filter(x => typeof x === 'string');
    const del = known.filter(id => !keep.has(id));
    if (del.length) {
      const gone = await sql()`DELETE FROM results WHERE id = ANY(${del}) RETURNING student_id, exam_id`;
      // حذف النتيجة يسمح للطالب بإعادة الاختبار بوقت جديد
      for (const g of gone) await sql()`DELETE FROM attempts WHERE student_id = ${g.student_id} AND exam_id = ${g.exam_id}`;
    }

    const clean = { ...d, results: [], teachers: d.teachers.map(({ password, ...t }) => t) };
    const json = JSON.stringify(clean);
    if (json.length > 4_000_000) return res.status(413).json({ error: 'حجم البيانات كبير جداً' });
    await sql()`INSERT INTO app_data (id, data, updated_at) VALUES (1, ${json}::jsonb, now())
                ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;

    res.status(200).json({ ok: true, results: await allResults() });
  });
}
