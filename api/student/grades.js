import { guard, run, body, ip, tooMany, fail, sql, loadData, studentByCode, buildStudentCard } from '../../lib/core.js';

/* صفحة درجات الطالب: بكوده فقط، ويرى درجاته هو وحده */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const k = 's:' + ip(req);
    const [busy, d] = await Promise.all([tooMany(k, 20, 10), loadData()]);
    if (busy) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, body(req).code);
    if (!st) { await fail(k); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    const r = await sql()`SELECT data FROM results WHERE student_id = ${st.id} ORDER BY created_at, id`;
    const card = buildStudentCard(d, st, r.map(x => x.data));
    if (!card.enabled) return res.status(404).json({ error: 'لا يوجد اختبار مفعّل لصفك حالياً' });
    res.status(200).json({ card });
  });
}
