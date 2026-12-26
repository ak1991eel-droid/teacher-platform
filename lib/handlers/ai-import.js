import { guard, run, body, isTeacher, makeSession, tooMany, fail } from '../core.js';

/*
  القراءة الذكية لملفات الأسئلة عبر Vercel AI Gateway.
  المصادقة بتوكن OIDC الخاص بالمشروع (يصل تلقائياً مع كل طلب على Vercel) — لا مفتاح API ولا أسرار.
  النموذج الافتراضي مجاني؛ يمكن تغييره بمتغير البيئة AI_MODEL.
*/
const GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';
// المزوّد: مفتاح Gemini المجاني (GEMINI_API_KEY) وإلا Vercel AI Gateway. النماذج بالترتيب: الأسرع أولاً، والتالي احتياط عند الازدحام
export function provider(req) {
  const gk = process.env.GEMINI_API_KEY;
  if (gk) return { url: GEMINI + '/chat/completions', key: gk, models: (process.env.AI_MODEL ? [process.env.AI_MODEL] : []).concat(['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite']), name: 'gemini' };
  const tok = req.headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN || process.env.AI_GATEWAY_API_KEY;
  return tok ? { url: GATEWAY, key: tok, models: [process.env.AI_MODEL || 'nvidia/nemotron-3.5-lightning-free'], name: 'vercel' } : null;
}

const SYS = `أنت أداة لاستخراج أسئلة الاختبارات من نص ملف (عربي أو إنكليزي أو مختلط).
أعد JSON فقط بهذا الشكل بدون أي كلام آخر:
{"questions":[{"type":"mc","text":"نص السؤال","choices":["خيار1","خيار2","خيار3","خيار4"],"correct":0},{"type":"tf","text":"نص العبارة","correct":0}]}
القواعد:
- "mc" سؤال اختيار من متعدد: انسخ الخيارات كما هي بدون الحروف (أ) ب) ج) د) A. B.) وبحد أقصى 4 خيارات، و"correct" رقم الخيار الصحيح بدءاً من 0.
- "tf" سؤال صح أو خطأ: "correct" يساوي 0 إذا كانت الإجابة صح، و1 إذا كانت خطأ.
- استخرج الإجابة الصحيحة من الملف نفسه بأي شكل وردت: علامة ✔ أو * أو (صح) أو سطر «الإجابة:» أو مفتاح إجابات في آخر الملف أو جدول. لا تخمّن: إذا لم تُذكر الإجابة في الملف فاجعل "correct": -1.
- انسخ نص السؤال كما هو بدون رقمه، ولا تضف إليه «الإجابة» أو «التصحيح» أو الشرح.
- تجاهل العناوين والتعليمات (مثل: السؤال الأول، ضع علامة صح أو خطأ، اختر الإجابة الصحيحة) ولا تعدّها أسئلة.
- أسئلة المقالية أو الإكمال بلا خيارات وليست صح/خطأ: تجاهلها.
- النص المحاط بـ ★ كان معلّماً في الملف (غامقاً أو ملوّناً أو مسطّراً) وغالباً يدل على الإجابة الصحيحة؛ لا تنسخ ★ في الناتج.
- لا تحذف أي سؤال ولا تكرّره، وحافظ على ترتيب الملف.`;

export function parseJson(s) {
  s = String(s || '').replace(/^[\s\S]*?```(?:json)?/i, m => (m.includes('```') ? '' : m)).replace(/```[\s\S]*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('bad json');
  return JSON.parse(s.slice(a, b + 1));
}
function clean(q) {
  const text = String(q && q.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (q.type === 'tf' || (!Array.isArray(q.choices) || q.choices.length < 2) && (q.correct === 0 || q.correct === 1 || q.correct === -1)) {
    const c = +q.correct; return { tf: true, text, choices: ['صح', 'خطأ'], correct: c === 0 || c === 1 ? c : -1 };
  }
  const choices = (q.choices || []).map(c => String(c || '').replace(/\s+/g, ' ').trim().replace(/^[\(\[]?\s*[أاإبجدهـA-Ea-e]\s*[\)\]\.\-–:]\s+/, '').replace(/\s*[★✔✓√*]+\s*$/, '').replace(/^★|★$/g, '').trim()).filter(Boolean).slice(0, 4);
  if (choices.length < 2) return null;
  const c = Number.isInteger(+q.correct) && +q.correct >= 0 && +q.correct < choices.length ? +q.correct : -1;
  return { tf: false, text, choices, correct: c };
}

async function callOne(pv, model, text, ms, sys) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(pv.url, { method: 'POST', signal: ctl.signal, headers: { Authorization: 'Bearer ' + pv.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ model, temperature: 0, max_tokens: 32000, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: sys || SYS }, { role: 'user', content: text }] }, pv.effort ? { reasoning_effort: pv.effort } : {})) });
    return { r, j: await r.json().catch(() => ({})), model };
  } finally { clearTimeout(timer); }
}
// يجرّب النماذج بالترتيب: إذا كان أحدها مزدحماً (429/503/500) أو تأخر ينتقل للتالي
// cap: أقصى وقت لكل نموذج حتى يبقى وقت للاحتياط
export async function callAI(pv, text, sys, cap = 55000) {
  const t0 = Date.now(); let last;
  for (const m of pv.models) {
    const left = 55000 - (Date.now() - t0); if (left < 4000) break;
    try { last = await callOne(pv, m, text, Math.min(left, cap), sys); } catch (e) { last = { err: e }; continue; }
    if (last.r.ok || ![429, 500, 503, 504].includes(last.r.status)) return last;
  }
  if (last && last.r) return last;
  throw (last && last.err) || new Error('timeout');
}
export function aiError(res, pv, r, j) {
  console.error('ai', pv.name, r.status, JSON.stringify(j).slice(0, 400));
  const verify = JSON.stringify(j).includes('customer_verification_required');
  return res.status(502).json({ error: r.status === 429 ? 'الذكاء الاصطناعي مشغول الآن — أعد المحاولة بعد دقيقة' : verify ? 'القراءة الذكية تحتاج تفعيل مفتاح الذكاء الاصطناعي (GEMINI_API_KEY) في إعدادات الخادم' : 'تعذّرت القراءة الذكية (' + r.status + ')' });
}
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    if (await tooMany('ai:import', 60, 60)) return res.status(429).json({ error: 'طلبات كثيرة على القراءة الذكية — انتظر قليلاً' });
    await fail('ai:import');
    const text = String(body(req).text || '').slice(0, 24000);
    if (text.replace(/\s/g, '').length < 10) return res.status(400).json({ error: 'الملف فارغ' });
    const pv = provider(req);
    if (!pv) return res.status(503).json({ error: 'القراءة الذكية غير مفعّلة على هذا الخادم' });
    let r, j;
    try { const o = await callAI(pv, text); r = o.r; j = o.j; r.model = o.model; }
    catch (e) { return res.status(504).json({ error: 'تأخر الذكاء الاصطناعي في الرد — جرّب ملفاً أصغر أو أعد المحاولة' }); }
    if (!r.ok) {
      return aiError(res, pv, r, j);
    }
    let out;
    try { out = parseJson(j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content); }
    catch (e) { return res.status(502).json({ error: 'رد الذكاء الاصطناعي غير مفهوم — أعد المحاولة' }); }
    const qs = (Array.isArray(out.questions) ? out.questions : []).map(clean).filter(Boolean);
    res.status(200).json({ questions: qs, model: r.model || '' });
  });
}
