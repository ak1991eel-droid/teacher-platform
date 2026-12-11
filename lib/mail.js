import nodemailer from 'nodemailer';

/* إرسال البريد عبر Gmail المدرّس (كلمة مرور تطبيقات) */
export const mailReady = () => !!(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
export const mailTo = () => process.env.BACKUP_EMAIL || process.env.GMAIL_USER || '';
export const maskMail = m => String(m || '').replace(/^(.).*(@.*)$/, '$1***$2');
export async function sendMail({ subject, text, attachments }) {
  const user = process.env.GMAIL_USER, pass = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const tr = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  return tr.sendMail({ from: `منصة مدرّس الحاسوب <${user}>`, to: mailTo(), subject, text, attachments });
}
