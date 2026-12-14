import crypto from 'node:crypto';
import { guard, run, body, ip, tooMany, fail, checkCreds, makeSession, trustDevice, isTrustedDevice, sql, setPassword, strongPw } from '../core.js';
import { mailReady, sendMail, maskMail, mailTo } from '../mail.js';

/*
  دخول المدرّس:
  1) اسم المستخدم وكلمة المرور (5 محاولات خاطئة لكل جهاز و40 من كل الأجهزة خلال 15 دقيقة).
  2) من جهاز جديد: رمز من 6 أرقام يُرسل إلى Gmail المدرّس (صالح 10 دقائق، 5 محاولات)، ثم يصبح الجهاز موثوقاً 30 يوماً.
  وعند محاولات خاطئة كثيرة يصل تنبيه إلى البريد.
*/
const hash = (id, code) => crypto.createHash('sha256').update(id + ':' + code).digest('hex');
const when = () => new Date().toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' });
async function alert(req, what) {
  if (!mailReady() || await tooMany('alert:mail', 1, 60)) return;
  await fail('alert:mail');
  await sendMail({ subject: '⚠️ تنبيه أمني — منصة مدرّس الحاسوب', text: `${what}\n\nالوقت: ${when()}\nعنوان الجهاز: ${ip(req)}\nالمتصفح: ${String(req.headers['user-agent'] || '').slice(0, 160)}\n\nإذا لم تكن أنت: غيّر كلمة مرور المنصة فوراً (تسجيل الخروج ← تغيير كلمة المرور).` }).catch(() => {});
}
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const k = 't:' + ip(req), b = body(req), q = sql();
    if (await tooMany(k, 5, 15) || await tooMany('t:all', 40, 15))
      return res.status(429).json({ error: 'محاولات كثيرة — انتظر 15 دقيقة ثم حاول مجدداً' });

    // نسيت كلمة المرور: رمز إلى بريد المدرّس ثم كلمة مرور جديدة
    if (b.forgot) return forgot(req, res, b, q);

    // الخطوة الثانية: رمز البريد
    if (b.token) {
      const id = String(b.token).replace(/[^a-f0-9]/g, '').slice(0, 40), code = String(b.code || '').replace(/[^0-9]/g, '');
      const r = id ? await q`SELECT code_hash, tries, (exp > now()) AS live FROM otp WHERE id = ${id}` : [];
      if (!r.length || !r[0].live || r[0].tries >= 5) { if (r.length) await q`DELETE FROM otp WHERE id = ${id}`; return res.status(410).json({ error: 'انتهت صلاحية الرمز — سجّل الدخول من جديد', restart: true }); }
      if (r[0].code_hash !== hash(id, code)) {
        await q`UPDATE otp SET tries = tries + 1 WHERE id = ${id}`; await fail(k, 't:all');
        return res.status(401).json({ error: `الرمز غير صحيح (بقي ${Math.max(0, 4 - r[0].tries)} محاولات)` });
      }
      await q`DELETE FROM otp WHERE id = ${id}`;
      makeSession(res); if (b.remember !== false) trustDevice(res);
      return res.status(200).json({ ok: true });
    }

    if (!checkCreds(b.username, b.password)) {
      await fail(k, 't:all');
      if (await tooMany(k, 5, 15)) await alert(req, 'حدثت 5 محاولات دخول خاطئة متتالية على حساب المدرّس، وتم إيقاف هذا الجهاز 15 دقيقة.');
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }
    // جهاز موثوق أو البريد غير مُعدّ: دخول مباشر
    if (!mailReady() || isTrustedDevice(req)) { makeSession(res); return res.status(200).json({ ok: true }); }
    // جهاز جديد: رمز إلى البريد
    if (await tooMany('otp:send', 8, 15)) return res.status(429).json({ error: 'أُرسلت رموز كثيرة — انتظر قليلاً' });
    await fail('otp:send');
    const id = crypto.randomBytes(16).toString('hex'), code = String(crypto.randomInt(100000, 1000000));
    await q`DELETE FROM otp WHERE exp < now()`;
    await q`INSERT INTO otp (id, code_hash, exp) VALUES (${id}, ${hash(id, code)}, now() + interval '10 minutes')`;
    try {
      await sendMail({ subject: `رمز الدخول: ${code} — منصة مدرّس الحاسوب`, text: `رمز الدخول إلى لوحة المدرّس: ${code}\nصالح لمدة 10 دقائق.\n\nطُلب من جهاز جديد بتاريخ ${when()} (العنوان: ${ip(req)}).\nإذا لم تكن أنت: لا تشارك الرمز مع أحد، وغيّر كلمة مرور المنصة فوراً — فهذا يعني أن كلمة المرور معروفة لغيرك.` });
    } catch (e) {
      // تعذّر البريد: لا نُقفل المدرّس خارج نظامه
      await q`DELETE FROM otp WHERE id = ${id}`; makeSession(res); return res.status(200).json({ ok: true, mailFailed: true });
    }
    res.status(200).json({ otp: true, token: id, to: maskMail(mailTo()) });
  });
}

async function forgot(req, res, b, q) {
  if (!mailReady()) return res.status(400).json({ error: 'البريد غير مُعدّ — غيّر كلمة المرور من إعدادات Vercel' });
  const rh = (id, code) => hash('reset:' + id, code);
  if (b.forgot === 'start') {
    if (await tooMany('reset:send', 3, 60)) return res.status(429).json({ error: 'أُرسلت رموز كثيرة — انتظر ساعة' });
    await fail('reset:send');
    const id = crypto.randomBytes(16).toString('hex'), code = String(crypto.randomInt(100000, 1000000));
    await q`DELETE FROM otp WHERE exp < now()`;
    await q`INSERT INTO otp (id, code_hash, exp) VALUES (${id}, ${rh(id, code)}, now() + interval '10 minutes')`;
    await sendMail({ subject: `رمز إعادة تعيين كلمة المرور: ${code} — منصة مدرّس الحاسوب`, text: `رمز إعادة تعيين كلمة مرور المدرّس: ${code}\nصالح لمدة 10 دقائق.\n\nطُلب بتاريخ ${when()} (العنوان: ${ip(req)}).\nإذا لم تطلبه أنت فتجاهل هذه الرسالة — كلمة مرورك لم تتغير.` });
    return res.status(200).json({ ok: true, token: id, to: maskMail(mailTo()) });
  }
  if (b.forgot === 'finish') {
    const k = 't:' + ip(req), id = String(b.token || '').replace(/[^a-f0-9]/g, '').slice(0, 40), code = String(b.code || '').replace(/[^0-9]/g, '');
    const r = id ? await q`SELECT code_hash, tries, (exp > now()) AS live FROM otp WHERE id = ${id}` : [];
    if (!r.length || !r[0].live || r[0].tries >= 5) { if (r.length) await q`DELETE FROM otp WHERE id = ${id}`; return res.status(410).json({ error: 'انتهت صلاحية الرمز — اطلب رمزاً جديداً', restart: true }); }
    if (r[0].code_hash !== rh(id, code)) {
      await q`UPDATE otp SET tries = tries + 1 WHERE id = ${id}`; await fail(k, 't:all');
      return res.status(401).json({ error: `الرمز غير صحيح (بقي ${Math.max(0, 4 - r[0].tries)} محاولات)` });
    }
    if (!strongPw(b.next)) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 10 أحرف على الأقل وفيها حروف وأرقام' });
    await q`DELETE FROM otp WHERE id = ${id}`;
    await setPassword(b.next);
    makeSession(res); trustDevice(res);
    await sendMail({ subject: 'منصة الحاسوب: تمت إعادة تعيين كلمة المرور', text: `تمت إعادة تعيين كلمة مرور المدرّس عبر رمز البريد، وتسجيل الخروج من كل الأجهزة الأخرى.\nالوقت: ${when()}\nالعنوان: ${ip(req)}` }).catch(() => {});
    return res.status(200).json({ ok: true });
  }
  res.status(400).json({ error: 'طلب غير معروف' });
}
