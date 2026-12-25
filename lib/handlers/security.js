import { guard, isTeacher, body, revokeAll, setPassword, checkCreds, strongPw, makeSession, trustDevice, ip, tooMany, fail } from '../core.js';
import { mailReady, sendMail } from '../mail.js';

/* الخروج من كل الأجهزة: يُبطل كل جلسات المدرّس وكل الحاسبات المتذكَّرة،
   وتبقى هذه الحاسبة فقط داخلة. أي حاسبة أخرى تحتاج كلمة المرور + رمز البريد من جديد. */
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  const b = body(req);
  if (b.action === 'changePassword') return changePassword(req, res, b);
  if (b.action !== 'revokeAll') return res.status(400).json({ error: 'طلب غير معروف' });
  if (await tooMany('revoke', 10, 60)) return res.status(429).json({ error: 'محاولات كثيرة — حاول بعد قليل' });
  await fail('revoke');
  await revokeAll(b.pk);
  makeSession(res);
  if (b.keepThis !== false) trustDevice(res);
  if (mailReady()) {
    await sendMail({ subject: 'منصة الحاسوب: تم تسجيل الخروج من كل الأجهزة', text: `تم تسجيل الخروج من كل الأجهزة والحاسبات المتذكَّرة.\nالوقت: ${new Date().toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' })}\nمن العنوان: ${ip(req)}\n\nأي حاسبة أخرى تحتاج الآن كلمة المرور ورمز التحقق من بريدك.` }).catch(() => {});
  }
  res.status(200).json({ ok: true, mail: mailReady() });
}

/* تغيير كلمة المرور: يتطلب كلمة المرور الحالية، ويُخرج كل الأجهزة الأخرى، ويرسل تنبيهاً للبريد */
async function changePassword(req, res, b) {
  const k = 'chpw:' + ip(req);
  if (await tooMany(k, 5, 15)) return res.status(429).json({ error: 'محاولات كثيرة — انتظر 15 دقيقة' });
  if (!checkCreds(process.env.TEACHER_USERNAME, b.current)) { await fail(k); return res.status(400).json({ error: 'كلمة المرور الحالية غير صحيحة' }); }
  if (!strongPw(b.next)) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 10 أحرف على الأقل وفيها حروف وأرقام' });
  if (b.next === b.current) return res.status(400).json({ error: 'اكتب كلمة مرور مختلفة عن الحالية' });
  await setPassword(b.next);
  makeSession(res); trustDevice(res);
  if (mailReady()) await sendMail({ subject: 'منصة الحاسوب: تم تغيير كلمة المرور', text: `تم تغيير كلمة مرور المدرّس وتسجيل الخروج من كل الأجهزة الأخرى.\nالوقت: ${new Date().toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' })}\nمن العنوان: ${ip(req)}\n\nإذا لم تغيّرها أنت، ادخل فوراً وغيّرها، أو استعمل «نسيت كلمة المرور» من صفحة الدخول.` }).catch(() => {});
  res.status(200).json({ ok: true });
}
