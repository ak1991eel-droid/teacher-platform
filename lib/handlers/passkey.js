import crypto from 'node:crypto';
import { guard, run, body, ip, tooMany, fail, checkCreds, isTeacher, makeSession, sql, pkSign, loginOk } from '../core.js';
import { mailReady, sendMail } from '../mail.js';

/*
  الدخول بالبصمة أو الوجه (WebAuthn / Passkey) — للمدرّس فقط.
  البصمة لا تغادر الهاتف. الخادم يحفظ مفتاحاً عاماً فقط، والهاتف يوقّع تحدياً عشوائياً بعد مطابقة البصمة.
  - التفعيل يتطلب جلسة مدرّس + كلمة المرور، ويصل تنبيه إلى البريد.
  - التحدي صالح 5 دقائق ولمرة واحدة.
  - تغيير كلمة المرور يُبطل كل البصمات (gen)، و«إخراج كل الأجهزة» يُبطل بصمات الأجهزة الأخرى.
*/
const TTL = 5 * 60e3;
const sha = b => crypto.createHash('sha256').update(b).digest();
const un = s => Buffer.from(String(s || ''), 'base64url');
// تغيير كلمة المرور من Vercel يُبطل البصمات أيضاً
const cred = () => pkSign('cred:' + process.env.TEACHER_USERNAME + '|' + process.env.TEACHER_PASSWORD);
const newChallenge = kind => { const p = kind + '.' + (Date.now() + TTL) + '.' + crypto.randomBytes(18).toString('base64url'); return p + '.' + pkSign(p); };
function challengeOk(ch, kind) {
  const m = String(ch || '').split('.'); if (m.length !== 4 || m[0] !== kind || !(+m[1] > Date.now())) return false;
  const a = Buffer.from(m[3]), b = Buffer.from(pkSign(m.slice(0, 3).join('.')));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/* clientData: هل وُقّع هذا الطلب لهذا الموقع، ولهذا التحدي، ولهذا الغرض؟ */
function clientOk(req, raw, type, ch) {
  let c; try { c = JSON.parse(raw.toString('utf8')); } catch { return false; }
  const host = String(req.headers.host || ''), local = /^localhost(:\d+)?$/.test(host);
  return c.type === type && c.origin === (local ? 'http://' : 'https://') + host && c.crossOrigin !== true && un(c.challenge).toString('utf8') === ch;
}
/* authData: بصمة نطاق الموقع (32 بايت) + الأعلام: 1 = حضور المستخدم، 4 = تحقق بالبصمة/الوجه/رمز الهاتف */
function authOk(req, a) {
  return a.length >= 37 && a.subarray(0, 32).equals(sha(String(req.headers.host || '').split(':')[0])) && (a[32] & 5) === 5;
}
function readKey(spki) {
  try {
    const k = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' }), d = k.asymmetricKeyDetails || {};
    return (k.asymmetricKeyType === 'ec' && d.namedCurve === 'prime256v1') || (k.asymmetricKeyType === 'rsa' && d.modulusLength >= 2048) ? k : null;
  } catch { return null; }
}
const when = () => new Date().toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' });

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const b = body(req), q = sql(), act = b.action;

    if (act === 'loginOptions') return res.status(200).json({ challenge: newChallenge('l') });
    if (act === 'login') {
      const k = 't:' + ip(req);
      if ((await Promise.all([tooMany(k, 5, 15), tooMany('t:all', 40, 15)])).some(Boolean)) return res.status(429).json({ error: 'محاولات كثيرة — انتظر 15 دقيقة ثم حاول مجدداً' });
      const bad = async (error, x) => { await fail(k, 't:all'); return res.status(401).json({ error, ...x }); };
      const cd = un(b.clientData), ad = un(b.authData), id = String(b.id || '').slice(0, 1400);
      if (!challengeOk(b.challenge, 'l') || !clientOk(req, cd, 'webauthn.get', b.challenge) || !authOk(req, ad)) return bad('تعذّر التحقق من البصمة — حاول مرة أخرى');
      const r = await q`SELECT p.pub, p.counter::float8 AS counter, (p.gen = COALESCE((SELECT gen FROM auth_meta WHERE id = 1), 0) AND p.cred = ${cred()}) AS live FROM passkeys p WHERE p.id = ${id}`;
      if (!r.length || !r[0].live) return bad('البصمة غير مفعّلة على هذا الجهاز — ادخل بكلمة المرور ثم فعّلها من جديد', { gone: true });
      const key = readKey(Buffer.from(r[0].pub, 'base64'));
      let ok = false; try { ok = !!key && crypto.verify('sha256', Buffer.concat([ad, sha(cd)]), key, un(b.sig)); } catch {}
      const cnt = ad.readUInt32BE(33);
      if (!ok || ((cnt || r[0].counter) && cnt <= r[0].counter)) return bad('تعذّر التحقق من البصمة — حاول مرة أخرى');
      // التحدي لمرة واحدة: إعادة إرسال نفس الجواب تُرفض
      const once = await q`INSERT INTO otp (id, code_hash, exp) VALUES (${'pk:' + sha(String(b.challenge)).toString('hex')}, 'used', now() + interval '10 minutes') ON CONFLICT DO NOTHING RETURNING id`;
      if (!once.length) return bad('تعذّر التحقق من البصمة — حاول مرة أخرى');
      await q`DELETE FROM otp WHERE exp < now()`;
      await q`UPDATE passkeys SET counter = ${cnt}, last_used = now() WHERE id = ${id}`;
      makeSession(res);
      return loginOk(res, b);
    }

    if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
    if (act === 'regOptions') {
      const k = 'chpw:' + ip(req);
      if (await tooMany(k, 5, 15)) return res.status(429).json({ error: 'محاولات كثيرة — انتظر 15 دقيقة' });
      if (!checkCreds(process.env.TEACHER_USERNAME, b.password)) { await fail(k); return res.status(400).json({ error: 'كلمة المرور غير صحيحة' }); }
      return res.status(200).json({ challenge: newChallenge('r'), user: sha('ct-teacher|' + pkSign('user')).subarray(0, 16).toString('base64url') });
    }
    if (act === 'register') {
      const cd = un(b.clientData), id = String(b.id || ''), spki = un(b.pub);
      if (!challengeOk(b.challenge, 'r') || !clientOk(req, cd, 'webauthn.create', b.challenge) || !authOk(req, un(b.authData)) || !/^[\w-]{16,1400}$/.test(id) || !readKey(spki))
        return res.status(400).json({ error: 'تعذّر تفعيل البصمة على هذا الجهاز' });
      const name = String(b.name || 'جهاز').replace(/[<>&"'`]/g, '').slice(0, 40);
      const n = await q`INSERT INTO passkeys (id, pub, name, cred, gen) SELECT ${id}::text, ${spki.toString('base64')}::text, ${name}::text, ${cred()}::text, COALESCE((SELECT gen FROM auth_meta WHERE id = 1), 0)
                        WHERE (SELECT count(*) FROM passkeys) < 20 ON CONFLICT DO NOTHING RETURNING id`;
      if (!n.length) return res.status(400).json({ error: 'تعذّر الحفظ — احذف جهازاً قديماً من القائمة أولاً' });
      if (mailReady()) await sendMail({ subject: 'منصة الحاسوب: تم تفعيل الدخول بالبصمة', text: `تم تفعيل الدخول بالبصمة على جهاز: ${name}\nالوقت: ${when()}\nمن العنوان: ${ip(req)}\n\nإذا لم تفعّلها أنت، غيّر كلمة المرور فوراً: تغييرها يُبطل كل البصمات.` }).catch(() => {});
      return res.status(200).json({ ok: true });
    }
    // تشخيص: اسم خطأ المتصفح فقط يُكتب في سجل Vercel لمعرفة سبب رفض الجهاز للبصمة
    if (act === 'diag') { console.warn('passkey-diag', JSON.stringify([b.step, b.err, b.msg, b.ms].map(x => String(x ?? '').slice(0, 160)))); return res.status(200).json({ ok: true }); }
    if (act === 'list') {
      const r = await q`SELECT id, name, created_at, last_used FROM passkeys WHERE gen = COALESCE((SELECT gen FROM auth_meta WHERE id = 1), 0) AND cred = ${cred()} ORDER BY created_at DESC`;
      return res.status(200).json({ items: r });
    }
    if (act === 'remove') { await q`DELETE FROM passkeys WHERE id = ${String(b.id || '')}`; return res.status(200).json({ ok: true }); }
    res.status(400).json({ error: 'طلب غير معروف' });
  });
}
