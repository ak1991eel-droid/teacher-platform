import crypto from 'node:crypto';
import { guard, run, body, stuGate, sql, loadData, studentByCode, classExams, examQuestions, takenIds, today, makePerm, permValid, makeSnap, gradeAttempt, examTok } from '../core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req);
    const [g, d] = await Promise.all([stuGate(req, body(req)), loadData()]);
    if (g.blocked) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, b.code);
    if (!st) { await g.miss(); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }

    const ex = classExams(d, st).find(x => x.id === b.examId);
    if (!ex) return res.status(404).json({ error: 'الاختبار غير متاح' });
    if ((await takenIds(st.id)).has(ex.id)) return res.status(409).json({ error: 'سبق أن سلّمت هذا الاختبار' });
    if (d.portal && d.portal.examsOn === false) {
      const had = await sql()`SELECT 1 FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
      if (!had.length) return res.status(423).json({ error: 'الاختبار مخفي حالياً من قبل المدرس' });
    }
    const qs = examQuestions(d, ex);

    // وقت البدء وترتيب الأسئلة يُحفظان أول مرة فقط: إعادة تحميل الصفحة لا تعيد العدّاد ولا الترتيب
    const perm0 = makePerm(ex, qs);
    await sql()`INSERT INTO attempts (student_id, exam_id, perm, snap, seen_at) VALUES (${st.id}, ${ex.id}, ${JSON.stringify(perm0)}::jsonb, ${JSON.stringify(makeSnap(perm0, qs))}::jsonb, now()) ON CONFLICT DO NOTHING`;
    const a = await sql()`SELECT perm, snap, answers, extra_sec, progress, extract(epoch FROM started_at)::text AS att, extract(epoch FROM now() - started_at)::int AS el FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    // محاولة بدأت قبل هذا التحديث (بلا نسخة أسئلة) تكمل بالطريقة القديمة
    let perm = a[0].perm, snap = a[0].snap;
    if (!snap && !permValid(perm, qs, ex)) { perm = makePerm(ex, qs); await sql()`UPDATE attempts SET perm = ${JSON.stringify(perm)}::jsonb WHERE student_id = ${st.id} AND exam_id = ${ex.id}`; }
    if (!snap) snap = makeSnap(perm, qs);
    const remaining = (+ex.duration || 15) * 60 + (a[0].extra_sec || 0) - a[0].el;

    if (remaining <= 0) {
      // انتهى الوقت دون تسليم (انقطاع كهرباء مثلاً): تُصحَّح إجاباته المحفوظة قبل انتهاء الوقت. بلا إجابات محفوظة = صفر.
      // يستطيع المدرّس حذف النتيجة ليسمح بالإعادة. لا تُمس نتيجة مسجّلة (ON CONFLICT DO NOTHING)
      const { marks, ...g1 } = gradeAttempt(d, ex, snap, a[0].answers && a[0].answers.a), saved = marks.some(m => m.v !== null);
      const res0 = { id: crypto.randomUUID(), examId: ex.id, studentId: st.id, ...g1, date: today(), expired: true, ...(saved ? { fromSaved: true, leaves: +(a[0].progress && a[0].progress.leaves) || 0 } : {}) };
      await sql()`INSERT INTO results (id, student_id, exam_id, data) VALUES (${res0.id}, ${st.id}, ${ex.id}, ${JSON.stringify(res0)}::jsonb) ON CONFLICT DO NOTHING`;
      return res.status(410).json({ error: saved ? 'انتهى وقت الاختبار — سُلِّمت إجاباتك المحفوظة' : 'انتهى وقت هذا الاختبار — راجع المدرّس إن أردت إعادته' });
    }

    res.status(200).json({
      exam: { id: ex.id, title: ex.title, duration: ex.duration, grade: ex.grade, maxLeave: +ex.maxLeave || 0, n: snap.length },
      leaves: (a[0].progress && +a[0].progress.leaves) || 0,
      // الأسئلة والخيارات بترتيب هذا الطالب، وبدون الإجابة الصحيحة
      questions: snap.map(s => ({ id: s.id, text: s.text, img: s.img || undefined, choices: s.c.map(j => s.choices[j]) })),
      tok: examTok(b.code, ex.id), att: a[0].att, saved: a[0].answers || null, // إجاباته المحفوظة ليكمل من حيث توقف
      remaining
    });
  });
}
