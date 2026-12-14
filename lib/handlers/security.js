import { guard, isTeacher, body, revokeAll, makeSession, trustDevice, ip, tooMany, fail } from '../core.js';
import { mailReady, sendMail } from '../mail.js';

/* الخروج من كل الأجهزة: يُبطل كل جلسات المدرّس وكل الحاسبات المتذكَّرة،
   وتبقى هذه الحاسبة فقط داخلة. أي حاسبة أخرى تحتاج كلمة المرور + رمز البريد من جديد. */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  const b = body(req);
  if (b.action !== 'revokeAll') return res.status(400).json({ error: 'طلب غير معروف' });
  if (await tooMany('revoke', 10, 60)) return res.status(429).json({ error: 'محاولات كثيرة — حاول بعد قليل' });
  await fail('revoke');
  await revokeAll();
  makeSession(res);
  if (b.keepThis !== false) trustDevice(res);
  if (mailReady()) {
    await sendMail({ subject: 'منصة الحاسوب: تم تسجيل الخروج من كل الأجهزة', text: `تم تسجيل الخروج من كل الأجهزة والحاسبات المتذكَّرة.\nالوقت: ${new Date().toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' })}\nمن العنوان: ${ip(req)}\n\nأي حاسبة أخرى تحتاج الآن كلمة المرور ورمز التحقق من بريدك.` }).catch(() => {});
  }
  res.status(200).json({ ok: true, mail: mailReady() });
}
