import crypto from 'node:crypto';
import { guard, run, body, ip, tooMany, fail, sql, loadData, studentByCode, examQuestions, today, GRACE_SEC, permValid, identPerm, canShowAnswers, examFor } from '../core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req), d = await loadData();
    const k = 's:' + ip(req);
    if (await tooMany(k, 20, 10) || await tooMany('s:all', 300, 10)) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, b.code);
    if (!st) { await fail(k, 's:all'); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    const ex = (d.exams || []).find(x => x.id === b.examId && examFor(d, x, st));
    if (!ex) return res.status(404).json({ error: 'الاختبار غير موجود' });

    const a = await sql()`SELECT perm, extra_sec, extract(epoch FROM now() - started_at)::int AS el FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    if (!a.length) return res.status(403).json({ error: 'لم يبدأ هذا الاختبار' });
    if (a[0].el > (+ex.duration || 15) * 60 + (a[0].extra_sec || 0) + GRACE_SEC) return res.status(403).json({ error: 'انتهى الوقت المسموح للتسليم' });

    // التصحيح على الخادم فقط: الإجابات تصل بترتيب الطالب وتُعاد للترتيب الأصلي
    // sel = أسئلة هذا الطالب بترتيبها الأصلي (كل الأسئلة، أو عدد عشوائي منها حسب qCount)
    const qs = examQuestions(d, ex);
    const perm = permValid(a[0].perm, qs, ex) ? a[0].perm : identPerm(qs, ex);
    const sel = [...perm.q].sort((x, y) => x - y), pos = new Map(sel.map((qi, i) => [qi, i])), n = sel.length;
    const raw = Array.isArray(b.answers) ? b.answers : [];
    const canon = sel.map(() => null);
    perm.q.forEach((qi, k) => { const v = raw[k]; if (Number.isInteger(v) && v >= 0 && v < perm.c[k].length) canon[pos.get(qi)] = perm.c[k][v]; });
    const rawScore = sel.filter((qi, i) => canon[i] === qs[qi].correct).length;
    const total = Math.round(+ex.grade || n);
    const leaves = Math.max(0, Math.min(999, parseInt(b.leaves, 10) || 0));
    const result = { id: crypto.randomUUID(), examId: ex.id, studentId: st.id, score: Math.round(rawScore / n * total), total, rawScore, rawTotal: n, answers: canon, qids: sel.map(qi => qs[qi].id), date: today(), leaves, autoLeave: !!b.autoLeave };

    const ins = await sql()`INSERT INTO results (id, student_id, exam_id, data) VALUES (${result.id}, ${st.id}, ${ex.id}, ${JSON.stringify(result)}::jsonb)
                            ON CONFLICT (student_id, exam_id) DO NOTHING RETURNING id`;
    if (!ins.length) return res.status(409).json({ error: 'سبق تسليم هذا الاختبار' });

    // الإجابات الصحيحة لا تُرسل ما دام الاختبار مفعّلاً (حسب إعداد الاختبار)
    const review = canShowAnswers(ex) ? perm.q.map((qi, k) => {
      const v = raw[k], chosen = Number.isInteger(v) && v >= 0 && v < perm.c[k].length ? v : null;
      return { correct: perm.c[k].indexOf(qs[qi].correct), chosen, ok: canon[pos.get(qi)] === qs[qi].correct };
    }) : null;
    res.status(200).json({ res: result, review, answersMode: ex.showAns || 'after' });
  });
}
