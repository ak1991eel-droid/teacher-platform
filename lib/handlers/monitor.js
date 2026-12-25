import { guard, run, body, isTeacher, makeSession, sql } from '../core.js';

/* لوحة مراقبة الاختبار للمدرّس: تقدّم كل طالب ووقته، وتمديد الوقت */
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const examId = String(req.query && req.query.examId || '');
      const [att, rs, now] = await Promise.all([
        q`SELECT student_id, extract(epoch FROM started_at)::float AS started, extra_sec, progress, extract(epoch FROM seen_at)::float AS seen FROM attempts WHERE exam_id = ${examId}`,
        q`SELECT student_id, data->'score' AS score, data->'total' AS total, data->'expired' AS expired, (data->>'fromSaved') = 'true' AS "fromSaved", data->'leaves' AS leaves, (data->>'autoLeave') = 'true' AS auto_leave FROM results WHERE exam_id = ${examId}`,
        q`SELECT extract(epoch FROM now())::float AS t`
      ]);
      return res.status(200).json({ now: now[0].t, attempts: att, results: rs });
    }
    // تمديد الوقت: طالب واحد أو كل من بدأ ولم يسلّم
    const b = body(req), examId = String(b.examId || ''), add = Math.max(-3600, Math.min(7200, Math.round((+b.addMin || 0) * 60)));
    if (!examId || !add) return res.status(400).json({ error: 'طلب غير صالح' });
    // طالب واحد، أو قائمة طلاب (عند التصفية بالمرحلة/الشعبة)، أو كل من بدأ ولم يسلّم
    const ids = Array.isArray(b.studentIds) ? b.studentIds.filter(x => typeof x === 'string').slice(0, 5000) : null;
    const r = b.studentId
      ? await q`UPDATE attempts SET extra_sec = GREATEST(0, extra_sec + ${add}) WHERE exam_id = ${examId} AND student_id = ${String(b.studentId)} RETURNING student_id`
      : ids
        ? (ids.length ? await q`UPDATE attempts a SET extra_sec = GREATEST(0, extra_sec + ${add}) WHERE exam_id = ${examId} AND student_id = ANY(${ids})
                AND NOT EXISTS (SELECT 1 FROM results r WHERE r.student_id = a.student_id AND r.exam_id = a.exam_id) RETURNING student_id` : [])
        : await q`UPDATE attempts a SET extra_sec = GREATEST(0, extra_sec + ${add}) WHERE exam_id = ${examId}
                AND NOT EXISTS (SELECT 1 FROM results r WHERE r.student_id = a.student_id AND r.exam_id = a.exam_id) RETURNING student_id`;
    res.status(200).json({ ok: true, count: r.length });
  });
}
