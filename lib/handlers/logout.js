import { clearSession, forgetDevice, body } from '../core.js';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'طريقة غير مسموحة' });
  clearSession(res);
  // خروج من حاسبة مشتركة/حاسبة الطلاب: تُنسى الحاسبة فلا تدخل مرة أخرى بدون رمز البريد
  if (body(req).forget) forgetDevice(res);
  res.status(200).json({ ok: true });
}
