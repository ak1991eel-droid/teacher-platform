import { guard, run, isTeacher, sql, makeSession } from '../core.js';

/*
  نتائج مباشرة للمدرّس (Long-polling):
  الطلب ينتظر على الخادم حتى تصل نتيجة جديدة أو يبدأ طالب اختباراً، ثم يعود فوراً
  (يفحص القاعدة كل ربع ثانية تقريباً، وأقصى انتظار 8 ثوانٍ ثم يُفتح طلب جديد).
*/
const sleep = ms => new Promise(r => setTimeout(r, ms));
export default async function handler(req, res) {
  if (!guard(req, res, ['GET'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res); // اللوحة مفتوحة = المدرّس موجود: تمديد الجلسة حتى لا تنتهي أثناء العمل
  await run(res, async () => {
    const q = sql();
    const since = String(req.query && req.query.since || '');
    if (!since) {
      // أول اتصال: الطلاب الذين يمتحنون الآن + مؤشر البداية
      const [inprog, now] = await Promise.all([
        q`SELECT a.student_id, a.exam_id, a.started_at FROM attempts a
          LEFT JOIN results r ON r.student_id = a.student_id AND r.exam_id = a.exam_id
          WHERE r.id IS NULL AND a.started_at > now() - interval '6 hours'`,
        q`SELECT now()::text AS t`
      ]);
      return res.status(200).json({ cursor: now[0].t, results: [], attempts: inprog, snapshot: true });
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      const [rs, at] = await Promise.all([
        q`SELECT data, created_at::text AS t FROM results WHERE created_at > ${since}::timestamptz ORDER BY created_at`,
        q`SELECT student_id, exam_id, started_at, started_at::text AS t FROM attempts WHERE started_at > ${since}::timestamptz`
      ]);
      if (rs.length || at.length) {
        const ts = [...rs.map(x => x.t), ...at.map(x => x.t)].sort();
        return res.status(200).json({ cursor: ts[ts.length - 1], results: rs.map(x => x.data), attempts: at.map(({ t, ...a }) => a) });
      }
      await sleep(250);
    }
    res.status(200).json({ cursor: since, results: [], attempts: [] });
  });
}
