import { guard, run, body, ip, tooMany, fail, sql, loadData, studentByCode, examQuestions, canShowAnswers } from '../core.js';

/* مراجعة الطالب لإجاباته: فقط بعد إيقاف الاختبار (أو حسب إعداده) */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const k = 's:' + ip(req), b = body(req);
    const [busy, all, d] = await Promise.all([tooMany(k, 20, 10), tooMany('s:all', 300, 10), loadData()]);
    if (busy || all) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, b.code);
    if (!st) { await fail(k, 's:all'); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    const ex = (d.exams || []).find(x => x.id === b.examId);
    if (!ex) return res.status(404).json({ error: 'الاختبار غير موجود' });
    if (!canShowAnswers(ex)) return res.status(403).json({ error: (ex.showAns || 'after') === 'never' ? 'المدرّس لم يسمح بعرض الإجابات لهذا الاختبار' : 'تظهر الإجابات بعد انتهاء الاختبار' });
    const r = await sql()`SELECT data FROM results WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    if (!r.length) return res.status(404).json({ error: 'لم تؤدِّ هذا الاختبار' });
    const ans = r[0].data.answers || [], qids = r[0].data.qids;
    // إذا امتحن الطالب بجزء من الأسئلة تُعرض أسئلته هو فقط
    const qs = Array.isArray(qids) && qids.length === ans.length ? qids.map(id => (d.questions || []).find(q => q.id === id)) : examQuestions(d, ex);
    res.status(200).json({ title: ex.title, score: r[0].data.score, total: r[0].data.total,
      items: qs.map((q, i) => q && ({ text: q.text, img: q.img || undefined, choices: q.choices, correct: q.correct, chosen: Number.isInteger(ans[i]) ? ans[i] : null })).filter(Boolean) });
  });
}
