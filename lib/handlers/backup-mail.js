import nodemailer from 'nodemailer';
import { guard, run, isTeacher, makeSession, sql, allResults, tooMany, fail } from '../core.js';

/*
  إرسال نسخة احتياطية كاملة إلى Gmail المدرّس:
  - تلقائياً كل أسبوع (Vercel Cron → /api/cron/backup، محمي بـ CRON_SECRET)
  - أو يدوياً من الإعدادات (المدرّس فقط)
  الإعداد: GMAIL_USER + GMAIL_APP_PASSWORD (كلمة مرور تطبيقات من Google)، والمستلم BACKUP_EMAIL أو GMAIL_USER نفسه.
*/
async function buildPack() {
  const q = sql();
  const [row, results, images, archives] = await Promise.all([
    q`SELECT data, ver FROM app_data WHERE id = 1`, allResults(),
    q`SELECT id, mime, data FROM q_images ORDER BY id`, q`SELECT id, title, data, results, created_at FROM archives ORDER BY created_at`]);
  return { format: 'ct-full-backup', v: 1, created: new Date().toISOString(), data: row[0] ? row[0].data : null, results, images, archives };
}
async function sendBackup(why) {
  const user = process.env.GMAIL_USER, pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) return { ok: false, status: 503, error: 'الإرسال إلى الإيميل غير مُعدّ على الخادم' };
  const to = process.env.BACKUP_EMAIL || user;
  let pack = await buildPack(), note = '';
  let json = JSON.stringify(pack);
  if (json.length > 20e6) { pack = { ...pack, images: [] }; json = JSON.stringify(pack); note = '\n(الصور غير مرفقة بسبب الحجم — نزّل النسخة الكاملة من الموقع)'; }
  const d = pack.data || {}, day = new Date().toISOString().slice(0, 10);
  const tr = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  await tr.sendMail({
    from: `منصة مدرّس الحاسوب <${user}>`, to,
    subject: `نسخة احتياطية — منصة مدرّس الحاسوب — ${day}`,
    text: `نسخة احتياطية ${why === 'cron' ? 'أسبوعية تلقائية' : 'طلبتها من الإعدادات'} بتاريخ ${day}.\n\n` +
      `الطلاب: ${(d.students || []).length}\nالصفوف: ${(d.classes || []).length}\nالأسئلة: ${(d.questions || []).length}\nنتائج الاختبارات: ${pack.results.length}\nصور الأسئلة: ${pack.images.length}\nأرشيف السنوات: ${pack.archives.length}${note}\n\n` +
      `للاستعادة: الإعدادات ← «استعادة من ملف» واختر الملف المرفق.\nاحتفظ بهذه الرسالة.`,
    attachments: [{ filename: `teacher-platform-full-backup_${day}.json`, content: json, contentType: 'application/json' }]
  });
  return { ok: true, to, size: json.length };
}
// يدوي من الإعدادات
export async function mailNow(req, res) {
  if (!guard(req, res, ['POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    if (await tooMany('mail:now', 6, 60)) return res.status(429).json({ error: 'أُرسلت نسخ كثيرة — انتظر قليلاً' });
    await fail('mail:now');
    const r = await sendBackup('manual').catch(e => ({ ok: false, status: 502, error: 'تعذّر الإرسال: ' + String(e && e.message || e).slice(0, 120) }));
    if (!r.ok) return res.status(r.status || 502).json({ error: r.error });
    res.status(200).json({ ok: true, to: r.to.replace(/^(.).*(@.*)$/, '$1***$2'), size: r.size });
  });
}
// أسبوعي من Vercel Cron
export async function cron(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== 'Bearer ' + secret) return res.status(401).json({ error: 'unauthorized' });
  try {
    const r = await sendBackup('cron');
    res.status(r.ok ? 200 : (r.status || 502)).json(r.ok ? { ok: true, size: r.size } : { error: r.error });
  } catch (e) { res.status(502).json({ error: String(e && e.message || e).slice(0, 200) }); }
}
