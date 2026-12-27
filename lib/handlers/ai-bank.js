import { guard, run, body, isTeacher, makeSession, tooMany, fail } from '../core.js';
import { provider, callAI, parseJson, aiError } from './ai-import.js';

/*
  القراءة الذكية لبنك الأسئلة بكل الأنواع: من صفحات كتاب (صور) أو من نص ملف.
  كل سؤال يرجع ومعه نوعه وجوابه وموضوعه ورقم الصفحة. لا يُحفظ شيء هنا: المدرّس يراجع ثم يضيف.
*/
const TYPES = ['mc', 'tf', 'def', 'list', 'exp', 'cmp', 'why', 'fill'];
const SYS = (make, topics) => `أنت مساعد مدرّس حاسوب عراقي. تقرأ المحتوى سطراً سطراً وتستخرج منه أسئلة امتحانية مصنّفة.
أعد JSON فقط بهذا الشكل بلا أي كلام آخر:
{"items":[{"type":"def","text":"نظام الملفات","answer":"...","page":12,"topic":"الفصل الأول — نظام الملفات","made":false},{"type":"mc","text":"...","choices":["..","..",".."],"correct":0,"page":12,"topic":"..","made":false},{"type":"tf","text":"...","correct":0,"page":13,"topic":"..","made":false}]}
الأنواع:
- "mc" اختيار من متعدد: من 2 إلى 4 خيارات بلا حروفها، و"correct" رقم الصحيح بدءاً من 0. الخيارات التي بين قوسين داخل العبارة هي خيارات أيضاً.
- "tf" عبارة صح أو خطأ: "correct" يساوي 0 إذا كانت صحيحة و1 إذا كانت خاطئة.
- "def" تعريف: في "text" المصطلح وحده بلا كلمة عرّف. إذا طلب السؤال تعريف عدة مصطلحات فاجعل كل مصطلح عنصراً مستقلاً.
- "list" تعداد (عدد، اذكر، ما مميزات/أنواع/مكونات). "exp" شرح أو خطوات (وضح، اشرح، كيف). "cmp" مقارنة. "why" تعليل أو أهمية أو سبب.
- "fill" فراغات: في "text" العبارة كاملة ومكان كل فراغ ______ (ست شرطات سفلية)، وفي "answer" ما يُكتب في الفراغ فقط، وإن تعددت الفراغات فافصل بينها بـ " / ".
قواعد إلزامية:
- الجواب "answer" من المحتوى المعطى فقط وبعباراته نفسها. ممنوع إضافة أي معلومة من خارجه أو من معرفتك. إذا لم يوجد الجواب في المحتوى فاجعل "answer": "" أو "correct": -1.
- افصل نقاط الجواب بسطر جديد (\\n).
- لا تحذف سؤالاً موجوداً ولا تكرّره. تجاهل أرقام الأسئلة ودرجاتها والترويسة والتعليمات.
- الأسئلة التي جوابها يعتمد على شكل أو صورة لا يمكن كتابتها نصاً: تجاهلها.
- "page" رقم الصفحة المكتوب فوق كل صفحة في الرسالة (وليس رقماً تقرؤه من الصورة). في النص بلا أرقام صفحات: الرقم المذكور بجانب السؤال مثل (ص 12)، وإلا 0.
- "topic" عنوان الفصل أو الموضوع الذي ينتمي إليه السؤال كما ورد في المحتوى، قصير وموحّد لكل أسئلة الموضوع نفسه.${topics.length ? ` المواضيع المستعملة حتى الآن (استعمل الاسم نفسه حرفياً إن استمر الموضوع): ${topics.map(t => '«' + t + '»').join('، ')}.` : ''}
${make ? `- كوّن أيضاً أسئلة من شرح المحتوى نفسه واجعل لها "made": true. من كل صفحة شرح: كل تعريف صريح (def)، وكل تعداد أو خطوات أو مقارنة واردة (list/exp/cmp/why)، ومن 2 إلى 4 أسئلة mc بثلاثة خيارات، ومن 2 إلى 3 فراغات fill، ومن 2 إلى 4 عبارات tf نصفها خاطئ بتغيير معلومة واحدة واضحة. كل جواب يجب أن يكون مكتوباً صراحةً في الصفحة. صفحات الغلاف والفهرس: لا شيء.` : '- استخرج الأسئلة المكتوبة فعلاً فقط، ولا تكوّن أسئلة جديدة من الشرح. "made" دائماً false.'}`;

const S = (v, n) => String(v ?? '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, n);
export function cleanItem(q, ok) {
  if (!q || !TYPES.includes(q.type)) return null;
  const text = S(q.text, 1500).replace(/\n/g, ' '); if (!text) return null;
  const pg = Math.trunc(+q.page) || 0, o = { type: q.type, text, page: ok.length ? (ok.includes(pg) ? pg : ok.length === 1 ? ok[0] : 0) : Math.max(0, Math.min(2000, pg)), topic: S(q.topic, 90).replace(/\n/g, ' '), made: !!q.made };
  if (q.type === 'mc') {
    o.choices = (Array.isArray(q.choices) ? q.choices : []).map(c => S(c, 300).replace(/\n/g, ' ')).filter(Boolean).slice(0, 4);
    if (o.choices.length < 2 || new Set(o.choices).size !== o.choices.length) return null;
  }
  if (q.type === 'mc' || q.type === 'tf') { const c = q.correct, n = q.type === 'tf' ? 2 : o.choices.length; o.correct = Number.isInteger(c) && c >= 0 && c < n ? c : -1; }
  else o.answer = S(q.answer, 4000);
  return o;
}
export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  if (!isTeacher(req)) return res.status(401).json({ error: 'غير مصرّح — سجّل الدخول' });
  makeSession(res);
  await run(res, async () => {
    if (await tooMany('ai:bank', 150, 60)) return res.status(429).json({ error: 'طلبات كثيرة على القراءة الذكية — انتظر قليلاً' });
    await fail('ai:bank');
    const b = body(req), topics = (Array.isArray(b.topics) ? b.topics : []).map(t => S(t, 90)).filter(Boolean).slice(-25);
    const pages = (Array.isArray(b.pages) ? b.pages : []).slice(0, 3).filter(p => p && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.img || '') && p.img.length < 1800000).map(p => ({ n: Math.trunc(+p.n) || 0, img: p.img }));
    const text = String(b.text || '').slice(0, 24000);
    if (!pages.length && text.replace(/\s/g, '').length < 10) return res.status(400).json({ error: 'الملف فارغ' });
    const pv = provider(req);
    if (!pv) return res.status(503).json({ error: 'القراءة الذكية غير مفعّلة على هذا الخادم' });
    // قراءة الصفحات تحتاج النموذج الأدق أولاً، والأخف احتياط عند الازدحام
    if (pv.name === 'gemini') pv.models = [...new Set((process.env.AI_MODEL ? [process.env.AI_MODEL] : []).concat(['gemini-flash-latest', 'gemini-flash-lite-latest']))];
    const content = pages.length ? pages.flatMap(p => [{ type: 'text', text: `صفحة رقم ${p.n}:` }, { type: 'image_url', image_url: { url: p.img } }]) : text;
    let o;
    try { o = await callAI(pv, content, SYS(!!b.make, topics), 36000); }
    catch (e) { return res.status(504).json({ error: 'تأخر الذكاء الاصطناعي في الرد' }); }
    if (!o.r.ok) return aiError(res, pv, o.r, o.j);
    let out;
    try { out = parseJson(o.j.choices && o.j.choices[0] && o.j.choices[0].message && o.j.choices[0].message.content); }
    catch (e) { return res.status(502).json({ error: 'رد الذكاء الاصطناعي غير مفهوم' }); }
    const items = (Array.isArray(out.items) ? out.items : []).map(q => cleanItem(q, pages.map(p => p.n))).filter(q => q && (b.make || !q.made));
    res.status(200).json({ items, model: o.model || '' });
  });
}
