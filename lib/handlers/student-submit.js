import crypto from 'node:crypto';
import { guard, run, body, stuGate, sql, loadData, studentByCode, examQuestions, today, GRACE_SEC, permValid, identPerm, makeSnap, gradeSnap, canShowAnswers, examFor } from '../core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req), d = await loadData();
    const g = await stuGate(req, b);
    if (g.blocked) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, b.code);
    if (!st) { await g.miss(); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    const ex = (d.exams || []).find(x => x.id === b.examId && examFor(d, x, st));
    if (!ex) return res.status(404).json({ error: 'الاختبار غير موجود' });

    const a = await sql()`SELECT perm, snap, progress, extra_sec, extract(epoch FROM now() - started_at)::int AS el FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    if (!a.length) return res.status(403).json({ error: 'لم يبدأ هذا الاختبار' });
    if (a[0].el > (+ex.duration || 15) * 60 + (a[0].extra_sec || 0) + GRACE_SEC) return res.status(403).json({ error: 'انتهى الوقت المسموح للتسليم' });

    // التصحيح على الخادم فقط: الإجابات تصل بترتيب الطالب وتُعاد للترتيب الأصلي
    // snap = أسئلة هذا الطالب كما بدأ بها، بترتيبه. محاولة قديمة بلا نسخة تُبنى نسختها من الأسئلة الحالية
    let snap = a[0].snap;
    if (!snap) { const qs = examQuestions(d, ex); snap = makeSnap(permValid(a[0].perm, qs, ex) ? a[0].perm : identPerm(qs, ex), qs); }
    const raw = Array.isArray(b.answers) ? b.answers : [], n = snap.length;
    const marks = snap.map((s, k) => { const v = raw[k]; return Number.isInteger(v) && v >= 0 && v < s.c.length ? { v, ...gradeSnap(d, s, s.c[v]) } : { v: null, idx: null, ok: false }; });
    const order = snap.map((s, k) => k).sort((x, y) => snap[x].o - snap[y].o); // الترتيب الأصلي للأسئلة
    const canon = order.map(k => marks[k].idx), rawScore = marks.filter(m => m.ok).length;
    const total = Math.round(+ex.grade || n);
    const leaves = Math.max(0, Math.min(999, Math.max(parseInt(b.leaves, 10) || 0, +(a[0].progress && a[0].progress.leaves) || 0)));
    const result = { id: crypto.randomUUID(), examId: ex.id, studentId: st.id, score: Math.round(rawScore / n * total), total, rawScore, rawTotal: n, answers: canon, qids: order.map(k => snap[k].id), date: today(), leaves, autoLeave: !!b.autoLeave };

    const ins = await sql()`INSERT INTO results (id, student_id, exam_id, data) VALUES (${result.id}, ${st.id}, ${ex.id}, ${JSON.stringify(result)}::jsonb)
                            ON CONFLICT (student_id, exam_id) DO NOTHING RETURNING id`;
    if (!ins.length) return res.status(409).json({ error: 'سبق تسليم هذا الاختبار' });

    // الإجابات الصحيحة لا تُرسل ما دام الاختبار مفعّلاً (حسب إعداد الاختبار)
    const review = canShowAnswers(ex) ? snap.map((s, k) => ({ correct: s.c.findIndex(j => gradeSnap(d, s, j).ok), chosen: marks[k].v, ok: marks[k].ok })) : null;
    res.status(200).json({ res: result, review, answersMode: ex.showAns || 'after' });
  });
}
