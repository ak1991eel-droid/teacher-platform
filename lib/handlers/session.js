import { configured, isTeacher, makeSession } from '../core.js';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const t = isTeacher(req);
  if (t) makeSession(res); // إعادة تحميل الصفحة تمدّد الجلسة
  res.status(200).json({ configured: configured(), teacher: t });
}
