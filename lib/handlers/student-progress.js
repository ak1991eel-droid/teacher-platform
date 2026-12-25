import { guard, run, body, sql, normCode, stuGate } from '../core.js';

/* نبض الطالب أثناء الاختبار: أين وصل وكم أجاب. يعيد الوقت المتبقي (يشمل أي وقت أضافه المدرّس).
   استعلام واحد صغير داخل القاعدة — لا يُحمّل بيانات النظام كاملة */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req);
    const code = normCode(b.code), examId = String(b.examId || '');
    if (!/^[A-Z0-9]{3,12}$/.test(code) || !examId) return res.status(400).json({ error: 'طلب غير صالح' });
    const g = await stuGate(req, b);
    if (g.blocked) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const int = v => Math.max(0, Math.min(1000, parseInt(v, 10) || 0));
    // leaves: عدد مرات خروج الطالب من صفحة الاختبار (كشف الغش)
    const prog = JSON.stringify({ at: int(b.at), answered: int(b.answered), total: int(b.total), leaves: int(b.leaves), lastLeave: Math.max(0, Math.min(4e9, parseInt(b.lastLeave, 10) || 0)) });
    // s = {n: رقم الحفظ، a: الإجابات}. الأحدث فقط يُكتب، فلا يمحو طلب متأخر إجابات أحدث
    const S = b.s && Array.isArray(b.s.a) && b.s.a.length <= 500 ? { n: Math.max(0, Math.min(1e9, parseInt(b.s.n, 10) || 0)), a: b.s.a.map(v => Number.isInteger(v) && v >= 0 && v < 50 ? v : null) } : null;
    const sj = S ? JSON.stringify(S) : null, sn = S ? S.n : 0;
    const r = await sql()`
      WITH s AS (SELECT e->>'id' AS sid FROM app_data, jsonb_array_elements(data->'students') e WHERE app_data.id = 1 AND upper(e->>'code') = ${code} LIMIT 1),
           x AS (SELECT COALESCE(NULLIF(e->>'duration', '')::numeric, 15) AS dur FROM app_data, jsonb_array_elements(data->'exams') e WHERE app_data.id = 1 AND e->>'id' = ${examId} LIMIT 1)
      UPDATE attempts a SET seen_at = now(),
        progress = jsonb_set(${prog}::jsonb, '{leaves}', to_jsonb(GREATEST(${int(b.leaves)}::int, COALESCE((a.progress->>'leaves')::int, 0)))),
        -- لا تُحفظ إجابات بعد انتهاء الوقت (سماح 10 ثوانٍ لتأخر الشبكة)
        answers = CASE WHEN ${sj}::jsonb IS NOT NULL AND now() <= a.started_at + make_interval(secs => x.dur * 60 + a.extra_sec + 10) AND ${sn}::int >= COALESCE((a.answers->>'n')::int, 0) THEN ${sj}::jsonb ELSE a.answers END
      FROM s, x WHERE a.student_id = s.sid AND a.exam_id = ${examId}
      RETURNING extract(epoch FROM (a.started_at + make_interval(secs => x.dur * 60 + a.extra_sec)) - now())::int AS remaining`;
    if (!r.length) await g.miss();
    if (!r.length) return res.status(404).json({ error: 'لا توجد محاولة' });
    res.status(200).json({ remaining: r[0].remaining });
  });
}
