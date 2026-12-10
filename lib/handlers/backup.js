import { guard, run, body, isTeacher, makeSession, sql, allResults } from '../core.js';

/*
  نسخة احتياطية كاملة خارج الخادم (ملف على حاسبة المدرّس): البيانات + نتائج الطلاب + صور الأسئلة + أرشيف السنوات.
  تُنزَّل وتُستعاد على أجزاء (حدّ حجم الطلب في Vercel). الاستعادة لا تحذف شيئاً: تحفظ نسخة من الحالي في السجل أولاً،
  والنتائج والصور والأرشيفات تُضاف فقط (لا يُكتب فوق الموجود).
*/
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const part = String(req.query.part || 'main');
      if (part === 'main') {
        const [row, results, imgs, arcs] = await Promise.all([q`SELECT data, ver FROM app_data WHERE id = 1`, allResults(),
          q`SELECT id FROM q_images ORDER BY id`, q`SELECT id FROM archives ORDER BY created_at`]);
        return res.status(200).json({ data: row[0] ? row[0].data : null, ver: row[0] ? row[0].ver : 0, results, imageIds: imgs.map(x => x.id), archiveIds: arcs.map(x => x.id) });
      }
      if (part === 'images') {
        const ids = String(req.query.ids || '').split(',').map(x => x.replace(/[^a-zA-Z0-9]/g, '')).filter(Boolean).slice(0, 20);
        const r = ids.length ? await q`SELECT id, mime, data FROM q_images WHERE id = ANY(${ids})` : [];
        return res.status(200).json({ images: r });
      }
      if (part === 'archive') {
        const r = await q`SELECT id, title, data, results, created_at FROM archives WHERE id = ${String(req.query.id || '')}`;
        return res.status(200).json({ archive: r[0] || null });
      }
      return res.status(400).json({ error: 'طلب غير معروف' });
    }
    const b = body(req);
    if (b.part === 'main') {
      const d = b.data;
      if (!d || typeof d !== 'object' || !Array.isArray(d.teachers) || !Array.isArray(d.students)) return res.status(400).json({ error: 'ملف النسخة غير صالح' });
      const clean = { ...d, results: [], teachers: d.teachers.map(({ password, ...t }) => t) };
      await q`INSERT INTO app_history (data, reason) SELECT data, 'before-backup-restore' FROM app_data WHERE id = 1`;
      let up = await q`UPDATE app_data SET data = ${JSON.stringify(clean)}::jsonb, ver = ver + 1, updated_at = now() WHERE id = 1 RETURNING ver`;
      if (!up.length) up = await q`INSERT INTO app_data (id, data, ver) VALUES (1, ${JSON.stringify(clean)}::jsonb, 1) RETURNING ver`;
      let added = 0;
      for (const r of (Array.isArray(b.results) ? b.results : [])) {
        if (!r || !r.id || !r.studentId || !r.examId) continue;
        const x = await q`INSERT INTO results (id, student_id, exam_id, data) VALUES (${String(r.id)}, ${String(r.studentId)}, ${String(r.examId)}, ${JSON.stringify(r)}::jsonb) ON CONFLICT DO NOTHING RETURNING id`;
        added += x.length;
      }
      return res.status(200).json({ ok: true, ver: up[0].ver, results: added });
    }
    if (b.part === 'images') {
      let n = 0;
      for (const im of (Array.isArray(b.images) ? b.images : []).slice(0, 30)) {
        if (!im || !/^[a-zA-Z0-9]{6,40}$/.test(im.id || '') || !/^image\/(jpeg|png|webp|gif)$/.test(im.mime || '') || typeof im.data !== 'string') continue;
        const x = await q`INSERT INTO q_images (id, mime, data) VALUES (${im.id}, ${im.mime}, ${im.data}) ON CONFLICT DO NOTHING RETURNING id`; n += x.length;
      }
      return res.status(200).json({ ok: true, images: n });
    }
    if (b.part === 'archive') {
      const a = b.archive;
      if (!a || !a.id || !a.data) return res.status(400).json({ error: 'أرشيف غير صالح' });
      await q`INSERT INTO archives (id, title, data, results, created_at) VALUES (${String(a.id)}, ${String(a.title || 'أرشيف')}, ${JSON.stringify(a.data)}::jsonb, ${JSON.stringify(a.results || [])}::jsonb, ${a.created_at || new Date().toISOString()}) ON CONFLICT DO NOTHING`;
      return res.status(200).json({ ok: true });
    }
    res.status(400).json({ error: 'طلب غير معروف' });
  });
}
