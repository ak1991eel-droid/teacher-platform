import { clearSession } from '../lib/core.js';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'طريقة غير مسموحة' });
  clearSession(res);
  res.status(200).json({ ok: true });
}
