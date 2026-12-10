import crypto from 'node:crypto';
import { guard, run, body, isTeacher, makeSession, sql } from '../core.js';

/* صور الأسئلة: GET ?id= يعرض الصورة (معرّف عشوائي طويل)، POST للمدرّس فقط لرفع صورة مصغّرة */
const OK_MIME = /^image\/(jpeg|png|webp|gif)$/;
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  await run(res, async () => {
    if (req.method === 'GET') {
      const id = String(req.query && req.query.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);
      const r = id ? await sql()`SELECT mime, data FROM q_images WHERE id = ${id}` : [];
      if (!r.length) return res.status(404).json({ error: 'الصورة غير موجودة' });
      res.setHeader('Content-Type', r[0].mime);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(200).send(Buffer.from(r[0].data, 'base64'));
    }
    if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
    makeSession(res);
    const m = String(body(req).data || '').match(/^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!m || !OK_MIME.test(m[1])) return res.status(400).json({ error: 'صيغة الصورة غير مدعومة' });
    if (m[2].length > 2_000_000) return res.status(413).json({ error: 'الصورة كبيرة جداً' });
    const id = crypto.randomBytes(12).toString('hex');
    await sql()`INSERT INTO q_images (id, mime, data) VALUES (${id}, ${m[1]}, ${m[2]})`;
    res.status(200).json({ id });
  });
}
