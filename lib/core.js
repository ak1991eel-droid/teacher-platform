import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';

/* ===== الإعدادات (من متغيرات البيئة في Vercel) ===== */
const DB_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export const configured = () =>
  !!(DB_URL && process.env.TEACHER_USERNAME && process.env.TEACHER_PASSWORD && (process.env.SESSION_SECRET || '').length >= 16);

let _sql = null;
export const sql = () => (_sql ||= neon(DB_URL));

/* إنشاء الجداول تلقائياً عند أول طلب.
   للسرعة: بصمة أوامر الجداول تُحفظ في القاعدة، فإذا لم تتغير منذ آخر مرة يكفي استعلام صغير واحد بدل كل الأوامر.
   أي تعديل على الأوامر أدناه يغيّر البصمة تلقائياً فتُنفَّذ مرة واحدة (إضافية فقط — لا حذف). */
const DDL = q => [
      q`CREATE TABLE IF NOT EXISTS app_data (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz DEFAULT now())`,
      q`CREATE TABLE IF NOT EXISTS results (id text PRIMARY KEY, student_id text NOT NULL, exam_id text NOT NULL, data jsonb NOT NULL, created_at timestamptz DEFAULT now(), UNIQUE (student_id, exam_id))`,
      q`CREATE TABLE IF NOT EXISTS attempts (student_id text NOT NULL, exam_id text NOT NULL, started_at timestamptz DEFAULT now(), PRIMARY KEY (student_id, exam_id))`,
      q`CREATE TABLE IF NOT EXISTS rl (k text NOT NULL, ts timestamptz DEFAULT now())`,
      q`CREATE INDEX IF NOT EXISTS rl_k ON rl (k, ts)`,
      // حماية البيانات: رقم نسخة يمنع الكتابة فوق بيانات أحدث، وسجل نسخ تلقائية، وسلة للنتائج المحذوفة
      q`ALTER TABLE app_data ADD COLUMN IF NOT EXISTS ver int NOT NULL DEFAULT 1`,
      q`CREATE TABLE IF NOT EXISTS app_history (id bigserial PRIMARY KEY, data jsonb NOT NULL, reason text, created_at timestamptz DEFAULT now())`,
      q`CREATE TABLE IF NOT EXISTS results_trash (id text, student_id text, exam_id text, data jsonb, deleted_at timestamptz DEFAULT now())`,
      // مراقبة الاختبار: ترتيب الأسئلة لكل طالب، تقدّمه، آخر اتصال، والوقت الإضافي
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS perm jsonb`,
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS progress jsonb`,
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS seen_at timestamptz`,
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS extra_sec int NOT NULL DEFAULT 0`,
      // إجابات الطالب أولاً بأول (تعود بعد تحديث الصفحة أو انقطاع الكهرباء)، ونسخة أسئلته كما بدأ بها
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS answers jsonb`,
      q`ALTER TABLE attempts ADD COLUMN IF NOT EXISTS snap jsonb`,
      // صور الأسئلة (منفصلة عن البيانات حتى لا يكبر الحفظ)، وأرشيف السنوات الدراسية
      q`CREATE TABLE IF NOT EXISTS q_images (id text PRIMARY KEY, mime text NOT NULL, data text NOT NULL, created_at timestamptz DEFAULT now())`,
      q`CREATE TABLE IF NOT EXISTS auth_meta (id int PRIMARY KEY, gen int NOT NULL DEFAULT 0)`,
      q`ALTER TABLE auth_meta ADD COLUMN IF NOT EXISTS pw_hash text`,
      q`CREATE TABLE IF NOT EXISTS otp (id text PRIMARY KEY, code_hash text NOT NULL, exp timestamptz NOT NULL, tries int NOT NULL DEFAULT 0)`,
      q`CREATE TABLE IF NOT EXISTS archives (id text PRIMARY KEY, title text NOT NULL, data jsonb NOT NULL, results jsonb NOT NULL DEFAULT '[]'::jsonb, created_at timestamptz DEFAULT now())`,
      // مفاتيح الدخول بالبصمة (مفتاح عام فقط — البصمة لا تصل إلى الخادم)
      q`CREATE TABLE IF NOT EXISTS passkeys (id text PRIMARY KEY, pub text NOT NULL, name text, counter bigint NOT NULL DEFAULT 0, gen int NOT NULL DEFAULT 0, cred text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), last_used timestamptz)`,
      q`CREATE TABLE IF NOT EXISTS schema_meta (k text PRIMARY KEY, v text NOT NULL)`
];
const SCHEMA = crypto.createHash('sha1').update(DDL.toString()).digest('hex').slice(0, 16);
let _ready = null;
export function ready() {
  if (!_ready) _ready = (async () => {
    const q = sql();
    try { const r = await q`SELECT v FROM schema_meta WHERE k = 'schema'`; if (r[0] && r[0].v === SCHEMA) return; } catch (e) {}
    // كل أوامر إنشاء الجداول في رحلة واحدة إلى القاعدة
    await q.transaction([...DDL(q), q`INSERT INTO schema_meta (k, v) VALUES ('schema', ${SCHEMA}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`]);
  })().catch(e => { _ready = null; throw e; });
  return _ready;
}

/* بيانات المنصة مخزّنة في ذاكرة الخادم: تُقرأ من القاعدة فقط إذا تغيّر رقم النسخة (كل حفظ يرفعه).
   دخول الطالب يصبح استعلاماً صغيراً بدل نقل كل البيانات في كل مرة. (للقراءة فقط — لا تعدّل الكائن المُرجَع) */
let _dc = { ver: -1, data: null };
export async function loadData() {
  const r = await sql()`SELECT ver, CASE WHEN ver = ${_dc.ver} THEN NULL ELSE data END AS data FROM app_data WHERE id = 1`;
  if (!r[0]) return null;
  if (r[0].data == null && r[0].ver === _dc.ver && _dc.data) return _dc.data;
  if (r[0].data == null) { const f = await sql()`SELECT ver, data FROM app_data WHERE id = 1`; _dc = { ver: f[0].ver, data: f[0].data }; return _dc.data; }
  _dc = { ver: r[0].ver, data: r[0].data };
  return _dc.data;
}
export async function allResults() {
  const r = await sql()`SELECT data FROM results ORDER BY created_at, id`;
  return r.map(x => x.data);
}

/* نجاح الدخول: ترجع البيانات مع الموافقة (نفس جواب GET /api/data) فلا تنتظر الصفحة طلباً ثانياً. إن تعذّرت القراءة تطلبها الصفحة وحدها */
export async function loginOk(res, b, extra) {
  const o = { ok: true, ...extra };
  if (b.load) try {
    const [row, results] = await Promise.all([sql()`SELECT data, ver FROM app_data WHERE id = 1`, allResults()]);
    const d = row[0] ? row[0].data : null; if (d) d.results = results;
    o.data = d; o.ver = row[0] ? row[0].ver : 0;
  } catch (e) { console.error(e); }
  return res.status(200).json(o);
}

/* ===== جلسة المدرّس: كوكي موقّع HttpOnly ===== */
const COOKIE = 'ct_s';
const HOURS = 8; // مدة الخمول القصوى: الجلسة تتمدد تلقائياً ما دامت اللوحة مفتوحة
// المفتاح مرتبط بكلمة المرور: تغيير كلمة المرور في Vercel يُخرج كل الجلسات القديمة
// ورقم «الجيل»: زر «الخروج من كل الأجهزة» يرفعه فتبطل كل الجلسات وكل الأجهزة المتذكَّرة القديمة فوراً
let AUTH_GEN = 0, _genAt = 0, PW_HASH = null; // PW_HASH: كلمة المرور التي غيّرها المدرّس من داخل المنصة (scrypt) — تتقدّم على كلمة Vercel
const key = () => crypto.createHash('sha256').update(process.env.SESSION_SECRET + '|' + process.env.TEACHER_USERNAME + '|' + process.env.TEACHER_PASSWORD + (AUTH_GEN ? '|g' + AUTH_GEN : '')).digest();
export async function loadGen() {
  if (!configured() || Date.now() - _genAt < 10000) return;
  try { await ready(); const r = await sql()`SELECT gen, pw_hash FROM auth_meta WHERE id = 1`; AUTH_GEN = r[0] ? r[0].gen : 0; PW_HASH = r[0] ? r[0].pw_hash || null : null; _genAt = Date.now(); }
  catch (e) { if (!_genAt) AUTH_GEN = -1; } // تعذّر التحقق أول مرة: لا تُقبل أي جلسة قديمة
}
/* تغيير كلمة المرور من داخل المنصة: تُخزَّن مُجزّأة (scrypt) ولا تُحفظ نصاً أبداً، وتُخرج كل الأجهزة */
export async function setPassword(pw) {
  await ready();
  const salt = crypto.randomBytes(16).toString('hex'), h = crypto.scryptSync(String(pw), salt, 64).toString('hex'), v = 's1$' + salt + '$' + h;
  const r = await sql()`INSERT INTO auth_meta (id, gen, pw_hash) VALUES (1, 1, ${v}) ON CONFLICT (id) DO UPDATE SET gen = auth_meta.gen + 1, pw_hash = ${v} RETURNING gen`;
  AUTH_GEN = r[0].gen; PW_HASH = v; _genAt = Date.now();
}
export const strongPw = p => typeof p === 'string' && p.length >= 10 && p.length <= 128 && /[A-Za-z\u0600-\u06FF]/.test(p) && /[0-9٠-٩]/.test(p);
export async function revokeAll(keepPk) {
  await ready();
  const r = await sql()`INSERT INTO auth_meta (id, gen) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET gen = auth_meta.gen + 1 RETURNING gen`;
  AUTH_GEN = r[0].gen; _genAt = Date.now();
  // بصمة الجهاز الذي ضغط الزر تبقى، وبصمات الأجهزة الأخرى تبطل
  if (keepPk) await sql()`UPDATE passkeys SET gen = ${AUTH_GEN} WHERE id = ${String(keepPk)} AND gen = ${AUTH_GEN - 1}`;
}
const sign = p => crypto.createHmac('sha256', key()).update(p).digest();

// يضيف كوكي دون حذف كوكي آخر أُضيف في نفس الرد
export function addCookie(res, c) {
  const cur = res.getHeader ? res.getHeader('Set-Cookie') : null;
  const list = (Array.isArray(cur) ? cur : cur ? [cur] : []).filter(x => !String(x).startsWith(c.split('=')[0] + '='));
  res.setHeader('Set-Cookie', [...list, c]);
}
export function makeSession(res) {
  const p = Buffer.from(JSON.stringify({ exp: Date.now() + HOURS * 3600e3, n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
  addCookie(res, `${COOKIE}=${p}.${sign(p).toString('base64url')}; Path=/; HttpOnly; Secure; SameSite=Strict`); // بلا Max-Age: تنتهي عند إغلاق المتصفح
}
/* جهاز موثوق (بعد رمز التحقق من البريد): لا يُطلب الرمز على نفس الجهاز لمدة 30 يوماً */
const DEV = 'ct_dev', DEV_DAYS = 30;
export function trustDevice(res) {
  const p = Buffer.from(JSON.stringify({ exp: Date.now() + DEV_DAYS * 864e5, n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
  addCookie(res, `${DEV}=${p}.${sign('dev:' + p).toString('base64url')}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${DEV_DAYS * 86400}`);
}
export function isTrustedDevice(req) { return !!trustedDeviceId(req); }
/* رقم الجهاز الموثوق (من كوكي الجهاز الموقّع) أو '' */
export function trustedDeviceId(req) {
  const raw = cookies(req)[DEV]; if (!raw) return '';
  const [p, s] = raw.split('.'); if (!p || !s) return '';
  const want = sign('dev:' + p), got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return '';
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? String(o.n || 'x') : ''; } catch { return ''; }
}
/* حد محاولات دخول المدرّس.
   جهاز المدرّس الموثوق (دخل منه سابقاً برمز البريد) له عدّاد خاص به: محاولات الغرباء من نفس الشبكة أو من كل الإنترنت
   لا تقفل المدرّس خارج منصته. أي جهاز آخر: 5 محاولات لكل عنوان و40 من كل الأجهزة خلال 15 دقيقة. */
export function teacherGate(req) {
  const dev = trustedDeviceId(req), k = 't:' + ip(req);
  const lim = dev ? [['td:' + dev, 5]] : [[k, 5], ['t:all', 40]];
  return {
    blocked: async () => (await Promise.all(lim.map(([x, n]) => tooMany(x, n, 15)))).some(Boolean),
    miss: () => fail(...new Set([...lim.map(x => x[0]), k, 't:all'])),
    key: dev ? 'td:' + dev : k
  };
}
export function clearSession(res) {
  addCookie(res, `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}
/* نسيان هذه الحاسبة: الدخول القادم منها يطلب رمز البريد */
export function forgetDevice(res) {
  addCookie(res, `${DEV}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}
function cookies(req) {
  const o = {};
  (req.headers.cookie || '').split(';').forEach(c => {
    const i = c.indexOf('=');
    if (i > 0) { try { o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); } catch {} }
  });
  return o;
}
export function isTeacher(req) {
  if (!configured()) return false;
  const raw = cookies(req)[COOKIE]; if (!raw) return false;
  const [p, s] = raw.split('.'); if (!p || !s) return false;
  const want = sign(p), got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return false;
  try { return JSON.parse(Buffer.from(p, 'base64url').toString()).exp > Date.now(); } catch { return false; }
}
export function checkCreds(user, pw) {
  const h = v => crypto.createHash('sha256').update(String(v ?? '')).digest();
  const u = crypto.timingSafeEqual(h(String(user ?? '').trim().toLowerCase()), h(process.env.TEACHER_USERNAME.trim().toLowerCase()));
  let p;
  if (PW_HASH && PW_HASH.startsWith('s1$')) {
    const [, salt, hx] = PW_HASH.split('$'), want = Buffer.from(hx, 'hex'), got = crypto.scryptSync(String(pw ?? ''), salt, 64);
    p = got.length === want.length && crypto.timingSafeEqual(got, want);
  } else p = crypto.timingSafeEqual(h(pw), h(process.env.TEACHER_PASSWORD));
  return u && p;
}

/* ===== تحديد عدد المحاولات الفاشلة ===== */
export const ip = req => String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || 'x').trim();
export async function tooMany(k, max, minutes) {
  const r = await sql()`SELECT count(*)::int AS n FROM rl WHERE k = ${k} AND ts > now() - make_interval(mins => ${minutes})`;
  return r[0].n >= max;
}
export async function fail(...keys) {
  if (keys.length) await sql()`INSERT INTO rl (k) SELECT unnest(${keys}::text[])`;
  if (Math.random() < 0.05) await sql()`DELETE FROM rl WHERE ts < now() - interval '1 day'`;
}

/* ===== حد محاولات الطلاب: لكل جهاز وليس للمدرسة كلها =====
   كل حاسبات المختبر تشترك بعنوان إنترنت واحد. الجهاز الذي دخل منه طالب بنجاح سابقاً يُحسب وحده،
   فعبث طالب على حاسبة لا يوقف الباقين. ومن يحمل رمز امتحانه (tok) لا يُمنع أبداً من الحفظ والتسليم.
   المفتاح من SESSION_SECRET فقط: لا يتأثر بتغيير كلمة مرور المدرّس أثناء الامتحان. */
const ssign = p => crypto.createHmac('sha256', 'student|' + process.env.SESSION_SECRET).update(p).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const SDEV = 'ct_sd';
export const pkSign = p => ssign('pk:' + p);
export const examTok = (code, examId) => ssign('ex:' + normCode(code) + ':' + examId);
function stuDevice(req) { const [id, s] = String(cookies(req)[SDEV] || '').split('.'); return id && s && same(s, ssign('dev:' + id)) ? id : ''; }
export function trustStudentDevice(req, res) {
  if (stuDevice(req)) return;
  const id = crypto.randomBytes(9).toString('hex');
  addCookie(res, `${SDEV}=${id}.${ssign('dev:' + id)}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${180 * 86400}`);
}
export async function stuGate(req, b) {
  if (b.tok && b.examId && same(b.tok, examTok(b.code, b.examId))) return { blocked: false, miss: async () => {} };
  const a = ip(req), dev = stuDevice(req);
  const lim = dev ? [['sd:' + dev, 10], ['si:' + a, 60]] : [['s:' + a, 20], ['s:all', 300]];
  const hit = await Promise.all(lim.map(([k, n]) => tooMany(k, n, 10)));
  return { blocked: hit.some(Boolean), miss: () => fail(...lim.map(x => x[0])) };
}

/* ===== حارس الطلبات ===== */
export function body(req) { return req.body && typeof req.body === 'object' ? req.body : {}; }
export function guard(req, res, methods) {
  res.setHeader('Cache-Control', 'no-store');
  if (!methods.includes(req.method)) { res.status(405).json({ error: 'طريقة غير مسموحة' }); return false; }
  if (req.method !== 'GET') {
    if (!String(req.headers['content-type'] || '').includes('application/json')) { res.status(415).json({ error: 'نوع الطلب غير مدعوم' }); return false; }
    const o = req.headers.origin;
    if (o) { let ok = false; try { ok = new URL(o).host === req.headers.host; } catch {} if (!ok) { res.status(403).json({ error: 'مصدر الطلب مرفوض' }); return false; } }
  }
  if (!configured()) { res.status(503).json({ error: 'الخادم غير مهيّأ — راجع متغيرات البيئة في Vercel' }); return false; }
  return true;
}
export async function run(res, fn) {
  try { await ready(); await fn(); }
  catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'خطأ في الخادم — حاول مجدداً' }); }
}

/* ===== منطق الطالب ===== */
// الأرقام العربية/الفارسية (٠-٩ / ۰-۹) تُحوَّل إلى 0-9 حتى يعمل الكود مهما كانت لوحة مفاتيح الطالب
export const normCode = c => String(c || '').replace(/[\u0660-\u0669]/g, x => x.charCodeAt(0) - 0x660).replace(/[\u06F0-\u06F9]/g, x => x.charCodeAt(0) - 0x6F0).replace(/\s+/g, '').toUpperCase();
export function studentByCode(d, code) {
  code = normCode(code);
  if (!d || !/^[A-Z0-9]{3,12}$/.test(code)) return null;
  return (d.students || []).find(s => String(s.code || '').toUpperCase() === code) || null;
}
export const examQuestions = (d, ex) => (ex.questionIds || []).map(id => (d.questions || []).find(q => q.id === id)).filter(Boolean);
/* الاختبار لمن؟ شعبة محددة (classId)، أو كل شعب مرحلة (stage = اسم الصف)، أو الجميع */
export const examFor = (d, x, st) => x.classId ? x.classId === st.classId : x.stage ? ((d.classes || []).find(c => c.id === st.classId) || {}).name === x.stage : true;
export const classExams = (d, st) => (d.exams || []).filter(x => x.active && examFor(d, x, st) && examQuestions(d, x).length);
/* عدد الأسئلة التي يمتحن بها كل طالب (qCount): 0 أو فارغ = كل أسئلة الاختبار */
export const examN = (ex, n) => { const k = parseInt(ex.qCount, 10) || 0; return k > 0 && k < n ? k : n; };
export async function takenIds(studentId) {
  const r = await sql()`SELECT exam_id FROM results WHERE student_id = ${studentId}`;
  return new Set(r.map(x => x.exam_id));
}
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Baghdad' });
export const GRACE_SEC = 180; // مهلة إضافية للتسليم بعد انتهاء الوقت (تأخر الشبكة)

/* ===== بطاقة درجات الطالب (تُستخدم في الخادم وفي الوضع المحلي) ===== */
export function buildStudentCard(d, st, results) {
  const P = Object.assign({ grades: true, school: false, exams: true }, d.portal || {});
  const cls = (d.classes || []).find(c => c.id === st.classId);
  const num = v => v !== undefined && v !== null && v !== '' && !isNaN(+v);
  const kids = c => Array.isArray(c.children) && c.children.length > 0;
  const cmax = c => kids(c) ? c.children.filter(k => !k.calc).reduce((s, k) => s + cmax(k), 0) : (+c.max || 0);
  const clip = (v, c) => Math.min(Math.max(+v, 0), +c.max || 100);
  const r2 = v => Math.round(v * 100) / 100;
  // ترحيل تلقائي: درجة الاختبار تظهر للطالب فوراً في العمود المختار حتى قبل أن يثبّتها المدرّس
  // إلى السجل الذي اختاره المدرّس (الأساسي أو سجل مضاف)، والنتيجة الأحدث (إعادة الاختبار) تظهر بدل القديمة
  const applied = d.autoApplied || {}, overs = {};
  const findLeaf = (cols, id) => { for (const c of cols || []) { if (kids(c)) { const f = findLeaf(c.children, id); if (f) return f; } else if (c.id === id) return c; } return null; };
  const regOf = k => !k || k === 'grades' ? d.grades : ((d.extraRegs || []).find(x => 'x:' + x.id === k) || {}).reg;
  (results || []).filter(r => r.studentId === st.id && !applied[r.id]).forEach(r => {
    const ex = (d.exams || []).find(e => e.id === r.examId); if (!ex || !ex.postCol || !r.total) return;
    const k = ex.postReg || 'grades', col = findLeaf((regOf(k) || {}).columns, ex.postCol);
    if (col && !col.calc) (overs[k] = overs[k] || {})[col.id] = Math.round(r.score / r.total * (+col.max || 0));
  });
  const over = overs.grades || {};
  // خصم السلوك (في السجل المختار B.reg): عمود يختاره المدرّس أو النتيجة النهائية
  const B = d.behavior || {}, bhCol = B.col || '', bhDed = bhCol ? (B.marks || []).filter(m => m.studentId === st.id).length * (+B.per || 0) : 0;
  const bhReg = B.reg || 'grades';
  const reg = (g, title, overlay, main) => {
    if (!g || !Array.isArray(g.columns) || !g.columns.length) return null;
    const row = Object.assign({}, (g.cells || {})[st.id] || {}, overlay || {});
    if (main && bhDed && bhCol !== '_result' && num(row[bhCol])) row[bhCol] = Math.max(0, +row[bhCol] - bhDed);
    const sub = c => {
      // مجموع العمود الرئيسي فقط بعد تعبئة كل فروعه
      if (kids(c)) { let s = 0, all = true, n = 0; c.children.forEach(k => { if (k.calc) return; n++; const r = sub(k); if (r.any) s += r.s; else all = false; }); return { s, any: all && n > 0 }; }
      return num(row[c.id]) ? { s: clip(row[c.id], c), any: true } : { s: 0, any: false };
    };
    const cols = [];
    const walk = (nodes, pre) => nodes.forEach(c => {
      const name = pre ? pre + ' › ' + c.name : c.name;
      if (kids(c)) {
        if (c.collapsed) { const r = sub(c); cols.push({ name, max: c.hideMax ? null : cmax(c), val: r.any ? r2(r.s) : null }); }
        else walk(c.children, name);
      } else if (!c.hidden) {
        cols.push({ name, max: c.hideMax ? null : (+c.max || 0), val: num(row[c.id]) ? clip(row[c.id], c) : null });
      }
    });
    walk(g.columns, '');
    let result = null;
    const res = g.result || {};
    if (res.show) {
      let tm = 0, tx = 0, missing = 0;
      const leaves = n => n.flatMap(c => kids(c) ? leaves(c.children) : [c]);
      // الأعمدة المخفية عن الطالب لا تدخل في نتيجته المعروضة، والنتيجة لا تظهر إلا بعد تعبئة كل الخانات
      leaves(g.columns).forEach(c => { if (c.calc) return; if (!num(row[c.id])) { missing++; return; } if (!c.hidden) { tm += clip(row[c.id], c); tx += +c.max || 0; } });
      if (missing) tx = 0;
      const isSum = res.type === 'sum', rd = main && bhCol === '_result' ? bhDed : 0;
      const sv = Math.max(0, tm - rd), pv = tx ? Math.max(0, Math.round(tm / tx * 100) - rd) : 0;
      result = { label: String(res.label || '').trim() || (isSum ? 'المجموع' : 'المعدل'), val: tx ? (isSum ? r2(sv) : pv + '%') : null, pass: tx ? (isSum ? sv / tx >= 0.5 : pv >= 50) : null };
    }
    if (!cols.length && !result) return null;
    return { title, cols, result };
  };
  const registers = [];
  if (P.grades) { const r = reg(d.grades, 'سجل الدرجات', over, bhReg === 'grades'); if (r) registers.push(r); }
  // سجل المدرسة أُلغي من الواجهة (بياناته محفوظة في d.schoolReg ولا تُعرض)
  (d.extraRegs || []).forEach(x => { if (!x.deleted && P['reg_' + x.id]) { const r = reg(x.reg, x.name || 'سجل', overs['x:' + x.id], bhReg === 'x:' + x.id); if (r) registers.push(r); } });
  const exams = P.exams ? (results || []).filter(r => r.studentId === st.id).map(r => {
    const ex = (d.exams || []).find(e => e.id === r.examId) || {}, m = ex.showAns || 'after';
    return { examId: r.examId, title: ex.title || 'اختبار', score: r.score, total: r.total, date: r.date, canReview: !!ex.id && (m === 'now' || (m === 'after' && !ex.active)) };
  }) : [];
  return {
    enabled: P.visible !== false && !!(P.grades || P.exams || (d.extraRegs || []).some(x => !x.deleted && P['reg_' + x.id])),
    name: st.name, cls: cls ? cls.name + (cls.section ? ' - ' + cls.section : '') : '',
    school: d.schoolName || '', registers, exams
  };
}

/* ===== خلط الأسئلة والخيارات لكل طالب ===== */
const shuf = n => { const a = [...Array(n).keys()]; for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const ident = n => [...Array(n).keys()];
// perm.q[k] = رقم السؤال الأصلي في الموضع k، و perm.c[k][j] = رقم الخيار الأصلي في الموضع j
export function makePerm(ex, qs) {
  const n = qs.length, k = examN(ex, n);
  // عدد أقل من الكل: أسئلة عشوائية مختلفة لكل طالب (وبدون خلط الترتيب تبقى بترتيبها الأصلي)
  let q = k < n ? shuf(n).slice(0, k) : (ex.shuffleQ === false ? ident(n) : shuf(n));
  if (k < n && ex.shuffleQ === false) q.sort((a, b) => a - b);
  return { q, c: q.map(qi => ex.shuffleC === false ? ident(qs[qi].choices.length) : shuf(qs[qi].choices.length)) };
}
export function permValid(p, qs, ex) {
  const k = ex ? examN(ex, qs.length) : qs.length;
  if (!p || !Array.isArray(p.q) || !Array.isArray(p.c) || p.q.length !== k || p.c.length !== k) return false;
  const seen = new Set(p.q);
  if (seen.size !== k || p.q.some(i => !(i >= 0 && i < qs.length))) return false;
  return p.q.every((qi, k) => Array.isArray(p.c[k]) && p.c[k].length === qs[qi].choices.length && new Set(p.c[k]).size === p.c[k].length && p.c[k].every(j => j >= 0 && j < qs[qi].choices.length));
}
export const identPerm = (qs, ex) => { const k = ex ? examN(ex, qs.length) : qs.length; return { q: ident(k), c: qs.slice(0, k).map(q => ident(q.choices.length)) }; };
/* نسخة أسئلة الطالب كما بدأ بها، بترتيبه: تعديل الاختبار أثناء أدائه لا يخلط أسئلته ولا تصحيحه */
export const makeSnap = (perm, qs) => perm.q.map((qi, k) => ({ o: qi, id: qs[qi].id, text: qs[qi].text, img: qs[qi].img || undefined, choices: qs[qi].choices, correct: qs[qi].correct, c: perm.c[k] }));
/* تصحيح خيار (رقمه الأصلي j) لسؤال من النسخة: إن صحّح المدرّس مفتاح الإجابة يُعتمد المفتاح الجديد،
   وإن حُذف السؤال أو استُبدل يُصحَّح بحسب ما رآه الطالب */
export function gradeSnap(d, s, j) {
  const cur = (d.questions || []).find(q => q.id === s.id), cc = cur && cur.choices;
  if (cc && s.choices.some(t => cc.includes(t))) {
    const t = s.choices[j], i = cc[j] === t ? j : cc.includes(t) ? cc.indexOf(t) : cc.length === s.choices.length ? j : -1;
    if (i >= 0) return { idx: i, ok: i === cur.correct };
  }
  return { idx: j, ok: j === s.correct };
}
/* تصحيح محاولة كاملة: raw = إجابات الطالب بترتيبه. تُستعمل عند التسليم، وعند انتهاء الوقت من إجاباته المحفوظة */
export function gradeAttempt(d, ex, snap, raw) {
  raw = Array.isArray(raw) ? raw : [];
  const n = snap.length;
  const marks = snap.map((s, k) => { const v = raw[k]; return Number.isInteger(v) && v >= 0 && v < s.c.length ? { v, ...gradeSnap(d, s, s.c[v]) } : { v: null, idx: null, ok: false }; });
  const order = snap.map((s, k) => k).sort((x, y) => snap[x].o - snap[y].o); // الترتيب الأصلي للأسئلة
  const rawScore = marks.filter(m => m.ok).length, total = Math.round(+ex.grade || n);
  return { marks, score: n ? Math.round(rawScore / n * total) : 0, total, rawScore, rawTotal: n, answers: order.map(k => marks[k].idx), qids: order.map(k => snap[k].id) };
}
/* إظهار الإجابات الصحيحة للطالب: after = بعد إيقاف الاختبار (افتراضي)، now = فوراً، never = أبداً */
export const canShowAnswers = ex => { const m = ex.showAns || 'after'; return m === 'now' || (m === 'after' && !ex.active); };
