import crypto from 'node:crypto';
import { guard, run, body, ip, tooMany, fail, sql, loadData, studentByCode, classExams, examQuestions, takenIds, today, makePerm, permValid, examN } from '../core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const k = 's:' + ip(req);
    const b = body(req);
    const [busy, all, d] = await Promise.all([tooMany(k, 20, 10), tooMany('s:all', 300, 10), loadData()]);
    if (busy || all) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, b.code);
    if (!st) { await fail(k, 's:all'); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }

    const ex = classExams(d, st).find(x => x.id === b.examId);
    if (!ex) return res.status(404).json({ error: 'الاختبار غير متاح' });
    if ((await takenIds(st.id)).has(ex.id)) return res.status(409).json({ error: 'سبق أن سلّمت هذا الاختبار' });
    if (d.portal && d.portal.examsOn === false) {
      const had = await sql()`SELECT 1 FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
      if (!had.length) return res.status(423).json({ error: 'الاختبار مخفي حالياً من قبل المدرس' });
    }
    const qs = examQuestions(d, ex);

    // وقت البدء وترتيب الأسئلة يُحفظان أول مرة فقط: إعادة تحميل الصفحة لا تعيد العدّاد ولا الترتيب
    await sql()`INSERT INTO attempts (student_id, exam_id, perm, seen_at) VALUES (${st.id}, ${ex.id}, ${JSON.stringify(makePerm(ex, qs))}::jsonb, now()) ON CONFLICT DO NOTHING`;
    const a = await sql()`SELECT perm, extra_sec, progress, extract(epoch FROM now() - started_at)::int AS el FROM attempts WHERE student_id = ${st.id} AND exam_id = ${ex.id}`;
    let perm = a[0].perm;
    if (!permValid(perm, qs, ex)) { perm = makePerm(ex, qs); await sql()`UPDATE attempts SET perm = ${JSON.stringify(perm)}::jsonb WHERE student_id = ${st.id} AND exam_id = ${ex.id}`; }
    const remaining = (+ex.duration || 15) * 60 + (a[0].extra_sec || 0) - a[0].el;

    if (remaining <= 0) {
      // انتهى الوقت دون تسليم: تُسجّل نتيجة صفر، ويستطيع المدرّس حذفها ليسمح بالإعادة
      const sel = [...perm.q].sort((x, y) => x - y), total = Math.round(+ex.grade || sel.length);
      const res0 = { id: crypto.randomUUID(), examId: ex.id, studentId: st.id, score: 0, total, rawScore: 0, rawTotal: sel.length, answers: sel.map(() => null), qids: sel.map(i => qs[i].id), date: today(), expired: true };
      await sql()`INSERT INTO results (id, student_id, exam_id, data) VALUES (${res0.id}, ${st.id}, ${ex.id}, ${JSON.stringify(res0)}::jsonb) ON CONFLICT DO NOTHING`;
      return res.status(410).json({ error: 'انتهى وقت هذا الاختبار — راجع المدرّس إن أردت إعادته' });
    }

    res.status(200).json({
      exam: { id: ex.id, title: ex.title, duration: ex.duration, grade: ex.grade, maxLeave: +ex.maxLeave || 0, n: perm.q.length },
      leaves: (a[0].progress && +a[0].progress.leaves) || 0,
      // الأسئلة والخيارات بترتيب هذا الطالب، وبدون الإجابة الصحيحة
      questions: perm.q.map((qi, k) => ({ id: qs[qi].id, text: qs[qi].text, img: qs[qi].img || undefined, choices: perm.c[k].map(j => qs[qi].choices[j]) })),
      remaining
    });
  });
}
