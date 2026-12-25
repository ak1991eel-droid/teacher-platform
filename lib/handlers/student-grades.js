import { guard, run, body, stuGate, trustStudentDevice, sql, loadData, studentByCode, buildStudentCard, classExams } from '../core.js';

/* صفحة درجات الطالب: بكوده فقط، ويرى درجاته هو وحده */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const [g, d] = await Promise.all([stuGate(req, body(req)), loadData()]);
    if (g.blocked) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, body(req).code);
    if (!st) { await g.miss(); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    trustStudentDevice(req, res);
    const r = await sql()`SELECT data FROM results WHERE student_id = ${st.id} ORDER BY created_at, id`;
    // قفل اختياري (من الإعدادات): معاينة الدرجات مقفلة ما دام لدى الطالب اختبار مفعّل لم يسلّمه
    const taken = new Set(r.map(x => x.data && x.data.examId));
    if (d.portal && d.portal.lockDuringExam && classExams(d, st).some(x => !taken.has(x.id))) return res.status(423).json({ error: 'معاينة الدرجات مقفلة أثناء وجود اختبار مفعّل — أكمل اختبارك أولاً' });
    const card = buildStudentCard(d, st, r.map(x => x.data));
    if (!card.enabled) return res.status(404).json({ error: 'معاينة الدرجات مخفية حالياً من قبل المدرس' });
    res.status(200).json({ card });
  });
}
