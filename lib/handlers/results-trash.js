import { guard, run, isTeacher, body, sql, allResults } from '../core.js';

/* سلة النتائج: النتائج المحذوفة لا تضيع — تُعرض هنا ويمكن استرجاعها إلى مكانها.
   الاسترجاع لا يكتب فوق نتيجة موجودة (إذا الطالب أعاد الاختبار تبقى نتيجته الجديدة). */
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const r = await q`SELECT DISTINCT ON (t.id) t.id, t.data, t.deleted_at, (r.id IS NOT NULL) AS taken
                        FROM results_trash t LEFT JOIN results r ON r.student_id = t.student_id AND r.exam_id = t.exam_id
                        ORDER BY t.id, t.deleted_at DESC`;
      r.sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
      return res.status(200).json({ items: r.slice(0, 500).map(x => ({ id: x.id, data: x.data, deletedAt: x.deleted_at, taken: x.taken })) });
    }
    const ids = (Array.isArray(body(req).ids) ? body(req).ids : []).filter(x => typeof x === 'string').slice(0, 500);
    if (!ids.length) return res.status(400).json({ error: 'لم تُحدَّد نتائج' });
    const back = await q`INSERT INTO results (id, student_id, exam_id, data)
                         SELECT DISTINCT ON (id) id, student_id, exam_id, data FROM results_trash WHERE id = ANY(${ids}) ORDER BY id, deleted_at DESC
                         ON CONFLICT DO NOTHING RETURNING id, student_id, exam_id`;
    if (back.length) {
      const got = back.map(x => x.id);
      await q`DELETE FROM results_trash WHERE id = ANY(${got})`;
      // الطالب الذي رجعت نتيجته يُعتبر ممتحناً (لا يُعاد له الاختبار)
    }
    res.status(200).json({ ok: true, restored: back.length, skipped: ids.length - back.length, results: await allResults() });
  });
}
