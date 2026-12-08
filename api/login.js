import { guard, run, body, ip, tooMany, fail, checkCreds, makeSession } from '../lib/core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const k = 't:' + ip(req);
    // 5 محاولات خاطئة لكل جهاز، و40 من كل الأجهزة معاً، خلال 15 دقيقة
    if (await tooMany(k, 5, 15) || await tooMany('t:all', 40, 15))
      return res.status(429).json({ error: 'محاولات كثيرة — انتظر 15 دقيقة ثم حاول مجدداً' });
    const b = body(req);
    if (!checkCreds(b.username, b.password)) {
      await fail(k, 't:all');
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }
    makeSession(res);
    res.status(200).json({ ok: true });
  });
}
