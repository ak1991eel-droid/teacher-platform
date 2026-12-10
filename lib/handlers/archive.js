import crypto from 'node:crypto';
import { guard, run, body, isTeacher, makeSession, sql, allResults } from '../core.js';

/*
  أرشيف السنة الدراسية: نسخة كاملة (البيانات + النتائج) تُحفظ في جدول منفصل.
  بدء سنة جديدة لا يحذف شيئاً نهائياً: نتائج الاختبارات تنتقل إلى الأرشيف قبل تفريغها.
*/
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const r = await q`SELECT id, title, created_at, jsonb_array_length(results) AS nres,
                          coalesce(jsonb_array_length(data->'students'), 0) AS nstu, octet_length(data::text) AS size FROM archives ORDER BY created_at DESC`;
      return res.status(200).json({ archives: r });
    }
    const b = body(req);
    if (b.action === 'create') {
      const title = String(b.title || '').trim().slice(0, 80) || ('أرشيف ' + new Date().toISOString().slice(0, 10));
      const row = await q`SELECT data FROM app_data WHERE id = 1`;
      if (!row.length) return res.status(400).json({ error: 'لا توجد بيانات' });
      const results = await allResults(), id = crypto.randomBytes(8).toString('hex');
      await q`INSERT INTO archives (id, title, data, results) VALUES (${id}, ${title}, ${JSON.stringify(row[0].data)}::jsonb, ${JSON.stringify(results)}::jsonb)`;
      let moved = 0;
      if (b.clearResults) {
        // النتائج محفوظة الآن في الأرشيف؛ نفرّغ جدول النتائج والمحاولات لبدء سنة جديدة
        const g = await q`DELETE FROM results RETURNING id`; moved = g.length;
        await q`DELETE FROM attempts`;
      }
      return res.status(200).json({ ok: true, id, title, results: results.length, moved });
    }
    if (b.action === 'restore') {
      const a = await q`SELECT title, data, results FROM archives WHERE id = ${String(b.id || '')}`;
      if (!a.length) return res.status(404).json({ error: 'الأرشيف غير موجود' });
      // قبل الاسترجاع: الحالة الحالية تُحفظ كأرشيف جديد، فلا يضيع شيء
      const cur = await q`SELECT data FROM app_data WHERE id = 1`, curRes = await allResults(), bid = crypto.randomBytes(8).toString('hex');
      if (cur.length) await q`INSERT INTO archives (id, title, data, results) VALUES (${bid}, ${'قبل استرجاع «' + a[0].title + '»'}, ${JSON.stringify(cur[0].data)}::jsonb, ${JSON.stringify(curRes)}::jsonb)`;
      await q`INSERT INTO app_history (data, reason) SELECT data, 'before-archive-restore' FROM app_data WHERE id = 1`;
      const up = await q`UPDATE app_data SET data = ${JSON.stringify(a[0].data)}::jsonb, ver = ver + 1, updated_at = now() WHERE id = 1 RETURNING ver`;
      await q`DELETE FROM attempts`;
      const old = await q`DELETE FROM results RETURNING id, student_id, exam_id, data`;
      for (const r of old) await q`INSERT INTO results_trash (id, student_id, exam_id, data) VALUES (${r.id}, ${r.student_id}, ${r.exam_id}, ${JSON.stringify(r.data)}::jsonb)`;
      for (const r of (a[0].results || [])) if (r && r.id) await q`INSERT INTO results (id, student_id, exam_id, data) VALUES (${r.id}, ${r.studentId}, ${r.examId}, ${JSON.stringify(r)}::jsonb) ON CONFLICT DO NOTHING`;
      return res.status(200).json({ ok: true, ver: up[0] ? up[0].ver : 0 });
    }
    if (b.action === 'rename') {
      await q`UPDATE archives SET title = ${String(b.title || '').slice(0, 80)} WHERE id = ${String(b.id || '')}`;
      return res.status(200).json({ ok: true });
    }
    res.status(400).json({ error: 'طلب غير معروف' });
  });
}
