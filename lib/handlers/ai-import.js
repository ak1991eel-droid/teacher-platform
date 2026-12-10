import { guard, run, body, isTeacher, makeSession, tooMany, fail } from '../core.js';

/*
  القراءة الذكية لملفات الأسئلة عبر Vercel AI Gateway.
  المصادقة بتوكن OIDC الخاص بالمشروع (يصل تلقائياً مع كل طلب على Vercel) — لا مفتاح API ولا أسرار.
  النموذج الافتراضي مجاني؛ يمكن تغييره بمتغير البيئة AI_MODEL.
*/
const GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';
let gemModel = null;
// المزوّد: مفتاح Gemini المجاني من Google AI Studio إن وُضع في متغير البيئة GEMINI_API_KEY، وإلا Vercel AI Gateway
async function provider(req) {
  const gk = process.env.GEMINI_API_KEY;
  if (gk) {
    if (!gemModel) {
      gemModel = process.env.AI_MODEL || 'gemini-flash-latest';
      try {
        const r = await fetch(GEMINI + '/models', { headers: { Authorization: 'Bearer ' + gk } }), j = await r.json();
        const ids = (j.data || []).map(m => String(m.id || '').replace(/^models\//, '')).filter(id => /flash/i.test(id) && !/image|tts|audio|live|embed|thinking-exp|vision/i.test(id));
        const pick = ids.find(id => /^gemini-flash-latest$/.test(id)) || ids.filter(id => !/lite|preview|exp/i.test(id)).sort().reverse()[0] || ids.sort().reverse()[0];
        if (pick && !process.env.AI_MODEL) gemModel = pick;
      } catch (e) {}
    }
    return { url: GEMINI + '/chat/completions', key: gk, model: gemModel, name: 'gemini' };
  }
  const tok = req.headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN || process.env.AI_GATEWAY_API_KEY;
  return tok ? { url: GATEWAY, key: tok, model: process.env.AI_MODEL || 'nvidia/nemotron-3.5-lightning-free', name: 'vercel' } : null;
}
const MODEL = () => gemModel || process.env.AI_MODEL || 'nvidia/nemotron-3.5-lightning-free';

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

function parseJson(s) {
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

async function callAI(pv, text) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 55000);
  try {
    const r = await fetch(pv.url, { method: 'POST', signal: ctl.signal, headers: { Authorization: 'Bearer ' + pv.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ model: pv.model, temperature: 0, max_tokens: 16000, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: SYS }, { role: 'user', content: text }] }, pv.effort ? { reasoning_effort: pv.effort } : {})) });
    return { r, j: await r.json().catch(() => ({})) };
  } finally { clearTimeout(timer); }
}
export async function ping(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (await tooMany('ai:ping', 25, 60)) return res.status(429).json({ error: 'limit' });
  await fail('ai:ping');
  const pv0 = await provider(req);
  if (!pv0) return res.status(200).json({ ok: false, why: 'no-provider' });
  const q = req.query || {}, pv = Object.assign({}, pv0, q.m ? { model: String(q.m) } : {}, q.r ? { effort: String(q.r) } : {});
  if (q.list && pv.name === 'gemini') { const r = await fetch(GEMINI + '/models', { headers: { Authorization: 'Bearer ' + pv.key } }); const j = await r.json(); return res.status(200).json({ ids: (j.data || []).map(m => m.id).filter(id => /gemini/.test(id)) }); }
  const t0 = Date.now();
  try {
    const { r, j } = await callAI(pv, '1. الحاسوب جهاز إلكتروني.\nالإجابة: صح ✔\n2. وحدة الإخراج هي:\nأ) الفأرة\nب) الشاشة ✔\nج) لوحة المفاتيح');
    let qs = null; try { qs = parseJson(j.choices[0].message.content).questions; } catch (e) {}
    return res.status(200).json({ ok: r.ok, status: r.status, ms: Date.now() - t0, provider: pv.name, model: pv.model, qs, err: r.ok ? undefined : JSON.stringify(j).slice(0, 300) });
  } catch (e) { return res.status(200).json({ ok: false, why: String(e).slice(0, 200), ms: Date.now() - t0 }); }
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
    const pv = await provider(req);
    if (!pv) return res.status(503).json({ error: 'القراءة الذكية غير مفعّلة على هذا الخادم' });
    let r, j;
    try { ({ r, j } = await callAI(pv, text)); }
    catch (e) { return res.status(504).json({ error: 'تأخر الذكاء الاصطناعي في الرد — جرّب ملفاً أصغر أو أعد المحاولة' }); }
    if (!r.ok) {
      console.error('ai', pv.name, r.status, JSON.stringify(j).slice(0, 400));
      const verify = JSON.stringify(j).includes('customer_verification_required');
      return res.status(502).json({ error: r.status === 429 ? 'الذكاء الاصطناعي مشغول الآن — أعد المحاولة بعد دقيقة' : verify ? 'القراءة الذكية تحتاج تفعيل مفتاح الذكاء الاصطناعي (GEMINI_API_KEY) في إعدادات الخادم' : 'تعذّرت القراءة الذكية (' + r.status + ')' });
    }
    let out;
    try { out = parseJson(j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content); }
    catch (e) { return res.status(502).json({ error: 'رد الذكاء الاصطناعي غير مفهوم — أعد المحاولة' }); }
    const qs = (Array.isArray(out.questions) ? out.questions : []).map(clean).filter(Boolean);
    res.status(200).json({ questions: qs, model: pv.model });
  });
}
