import crypto from 'node:crypto';
import { guard, run, body, sql, loadData, studentByCode, examQuestions, today, GRACE_SEC } from '../../lib/core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req), d = await loadData();
    const st = studentByCode(d, b.code);
    if (!st) return res.status(404).json({ error: 'كود الطالب غير موجود' });
    const ex = (d.exams || []).find(x => x.id === b.examId && (!x.classId || x.classId === st.classId));
    if (!ex) return res.status(404).json({ error: 'الاختبار غير موجود' });

    const a = await sql()`SELECT extract(epoch FROM now() - started_at)::int AS el FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    if (!a.length) return res.status(403).json({ error: 'لم يبدأ هذا الاختبار' });
    if (a[0].el > (+ex.duration || 15) * 60 + GRACE_SEC) return res.status(403).json({ error: 'انتهى الوقت المسموح للتسليم' });

    // التصحيح على الخادم فقط
    const qs = examQuestions(d, ex), n = qs.length;
    const raw = Array.isArray(b.answers) ? b.answers : [];
    const ans = qs.map((q, i) => (Number.isInteger(raw[i]) && raw[i] >= 0 && raw[i] < q.choices.length) ? raw[i] : null);
    const review = qs.map((q, i) => ({ correct: q.correct, chosen: ans[i], ok: ans[i] === q.correct }));
    const rawScore = review.filter(r => r.ok).length;
    const total = Math.round(+ex.grade || n);
    const result = { id: crypto.randomUUID(), examId: ex.id, studentId: st.id, score: Math.round(rawScore / n * total), total, rawScore, rawTotal: n, answers: ans, date: today() };

    const ins = await sql()`INSERT INTO results (id, student_id, exam_id, data) VALUES (${result.id}, ${st.id}, ${ex.id}, ${JSON.stringify(result)}::jsonb)
                            ON CONFLICT (student_id, exam_id) DO NOTHING RETURNING id`;
    if (!ins.length) return res.status(409).json({ error: 'سبق تسليم هذا الاختبار' });

    res.status(200).json({ res: result, review });
  });
}
