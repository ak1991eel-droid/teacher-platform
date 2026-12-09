import { guard, run, sql } from '../../lib/core.js';

/* نبض خفيف جداً: رقم نسخة البيانات فقط. يتغير مع كل حفظ من المدرّس (تفعيل اختبار، درجات...) */
export default async function handler(req, res) {
  if (!guard(req, res, ['GET'])) return;
  await run(res, async () => {
    const r = await sql()`SELECT ver FROM app_data WHERE id = 1`;
    res.status(200).json({ ver: r[0] ? r[0].ver : 0 });
  });
}
