import { guard, run, body, isTeacher, makeSession, sql } from '../lib/core.js';

/* سجل النسخ التلقائية: عرضها واستعادة أي نسخة (والحالية تُحفظ قبل الاستعادة) */
export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    const q = sql();
    if (req.method === 'GET') {
      const list = await q`SELECT id, created_at, reason, octet_length(data::text) AS size,
          CASE WHEN jsonb_typeof(data->'students') = 'array' THEN jsonb_array_length(data->'students') ELSE 0 END AS students,
          CASE WHEN jsonb_typeof(data->'questions') = 'array' THEN jsonb_array_length(data->'questions') ELSE 0 END AS questions,
          CASE WHEN jsonb_typeof(data->'classes') = 'array' THEN jsonb_array_length(data->'classes') ELSE 0 END AS classes,
          CASE WHEN jsonb_typeof(data->'grades'->'cells') = 'object' THEN (SELECT count(*) FROM jsonb_object_keys(data->'grades'->'cells'))::int ELSE 0 END AS graded
        FROM app_history ORDER BY id DESC LIMIT 300`;
      return res.status(200).json({ list });
    }
    const id = Number(body(req).id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'نسخة غير صالحة' });
    const h = await q`SELECT 1 FROM app_history WHERE id = ${id}`;
    if (!h.length) return res.status(404).json({ error: 'النسخة غير موجودة' });
    await q`INSERT INTO app_history (data, reason) SELECT data, 'before-restore' FROM app_data WHERE id = 1`;
    let up = await q`UPDATE app_data SET data = (SELECT data FROM app_history WHERE id = ${id}), ver = ver + 1, updated_at = now() WHERE id = 1 RETURNING ver`;
    if (!up.length) up = await q`INSERT INTO app_data (id, data, ver) SELECT 1, data, 1 FROM app_history WHERE id = ${id} RETURNING ver`;
    res.status(200).json({ ok: true, ver: up[0].ver });
  });
}
