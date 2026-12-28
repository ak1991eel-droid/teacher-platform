# دليل المشروع للذكاء الاصطناعي — منصة مدرّس الحاسوب
# PROJECT GUIDE FOR ANY AI ASSISTANT (read this first)

> To the AI reading this: the owner is an Iraqi computer teacher. **Reply to him in Iraqi Arabic.**
> He is not a programmer. You do the coding, testing, pushing and deployment checks; he only reviews the result.
> Read this whole file before changing anything.

---

## 1. Owner's rules (must be followed in every change)

1. **No data loss, ever (قانون لا فقدان بيانات).** Every update is additive: new tables/columns/keys only. Never drop tables, never rename JSON keys, never overwrite data wholesale. Deletions are soft (trash/archive) with restore where possible.
2. **Develop each idea in the best way for the whole system** — not only the part he asked about. Check how a change affects print, export, student portal, backup, calc columns, etc.
3. **Test before you push.** He was badly hurt in the past by "fix one thing, break another". Run the code, check the old features still work.
4. **Real-time updates everywhere** (live polling already exists — reuse it).
5. **Students must never see any teacher information** (answers, other students, teacher tabs, settings).
6. All UI text is **Arabic, RTL**.
7. Never print or ask for secrets in chat (passwords, API keys).

---

## 2. What the system is

A single-page Arabic web app for a computer teacher:
- Students & sections (stages/شعب), attendance, grade registers (with sub/main columns, sum/avg calc columns), behavior marks that deduct from a chosen column.
- Question bank (MC + true/false, groups by book topics, images, trash/restore), import from Word/Excel/HTML/text with rule-based parser + AI (Gemini) fallback.
- Online exams: server-side grading, server timer, one attempt per student, cheat detection (leaving the page counted, optional auto-submit), live monitor.
- Student portal (6-digit codes): grades preview, exams, review. Teacher can preview as any student.
- Print: grade sheets fit to one A4 page, login cards 10 per page.
- Backups: auto snapshots on server, full backup file download/restore, weekly email backup (Fridays), school-year archive.
- Security: signed HttpOnly session, 2-step email code for teacher on new devices, rate limits, alert emails.

Live site: Vercel (`/#teacher` opens the teacher login). GitHub: `ak1991eel-droid/teacher-platform`, branch `main` (push = auto deploy).

---

## 3. Files

| File | Role |
|---|---|
| `index.html` | The whole client (HTML+CSS+JS, ~400KB). All UI, all local logic. |
| `api/router.js` | The **only** serverless function. Routes `/api/<path>` to handlers via the `ROUTES` table. (Vercel Hobby allows max 12 functions, so everything goes through one.) |
| `lib/core.js` | DB connection (Neon), table creation `ready()`, sessions/cookies, signing, rate limiting `tooMany`, `normCode`, `buildStudentCard` (what a student sees). |
| `lib/mail.js` | Gmail sending via nodemailer. |
| `lib/handlers/*.js` | One file per route (login, data, live, monitor, student-*, backup, archive, img, ai-import, backup-mail…). |
| `vercel.json` | `builds` (router.js + index.html only), rewrite `/api/:path*` → router, security headers (CSP), cron `/api/cron/backup` every Friday 03:00 UTC. |
| `package.json` | deps: `@neondatabase/serverless`, `nodemailer`. ES modules. |
| `README.md` | Short deployment notes (Arabic). |
| `manifest.webmanifest`, `sw.js`, `icon*.png`, `app.ico` | Installable desktop/mobile app (PWA). sw.js is network-first for the page only and never touches `/api`. Every static file must also be listed in `vercel.json` → `builds`. |

**Add a new server route:** create `lib/handlers/x.js` exporting a handler `(req,res)`, import it in `api/router.js`, add one line to `ROUTES`. Do NOT add new files under `api/`.

---

## 4. Database (Postgres / Neon) — tables are created automatically in `ready()`

| Table | Content |
|---|---|
| `app_data` (id=1, data jsonb, ver) | The teacher's entire dataset as one JSON + version number (optimistic locking: client sends baseVer; 409 on conflict). |
| `app_history` | Automatic snapshots (every ~10 min of work and before any destructive action). |
| `results` | Exam results per student/exam. |
| `results_trash` | Deleted results (never truly erased). |
| `attempts` | Running exam attempts (perm order, `snap` = the student's own questions as started, `answers` = {n,a} autosaved answers, progress, seen_at, extra_sec, leaves). Grading uses `snap` (`gradeSnap`), so editing an exam mid-run is safe. Never recompute or rewrite existing `results` without the owner's explicit OK: grades are real. |
| `rl` | Rate-limit counters. |
| `q_images` | Question images (base64). |
| `archives` | School-year archives (data + results). |
| `otp` | Email login / password-reset codes (hashed). |
| `passkeys` | Teacher fingerprint/face login (WebAuthn): public keys only. Valid only while `gen` = `auth_meta.gen` and `cred` matches the env login (any password change invalidates all). Handler `lib/handlers/passkey.js`, no npm dependency. |
| `auth_meta` | `gen` (bumped by "sign out all devices" / password change → invalidates every session & trusted device) and `pw_hash` (in-app password, scrypt). |

Changing schema: only `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE … ADD COLUMN IF NOT EXISTS`.

---

## 5. Client data model (inside `app_data.data`, also cached in localStorage key `computer_teacher_v1`)

Important keys (don't rename): students, sections, grades register, `extraRegs` (cloned registers), `schoolReg` (old hidden register — keep), `qBank`, `qGroups`, `qTrash`, exams, `portal` (`visible`, `examsOn`, `lockDuringExam`), behavior config/log, calc-column definitions (`inputBak`/`inputMax` hold original grades of converted columns).

Report tab `gradeRep` (`secRep`, side preview `repFit`): `repData`/`repBody` (pass / fail / not examined per month, column and class; print tab `gradeRep`). Totals are coloured by `totHtml` (black pass, red < half).

`fillLog` = last runs of «تكملة حسب النظري» (`openFill`/`flPlan`/`flApply`/`flUndo`): fills only blank cells from a source column's ratio; used for undo and on-screen marking.

Key client functions to know: `DB.queuePush` (serialized saves with baseVer), `withCanon`/`setRegister` (switch registers), `calcColsApply`/`calcAllRegs` (run on each save), `effRowD` (applies behavior deduction at display/print/export — entered grades are never changed), `qiFromLines`/`tfParse`/`qiSmart` (question import), `fitPrint` (print scaling), `askOtp` (2-step login), `stuLockNav` (blocks student from going back to teacher pages).

---

## 6. Environment variables (set in hosting panel — values are secret, not in this file)

| Name | Purpose | Required |
|---|---|---|
| `DATABASE_URL` (or `POSTGRES_URL`) | Neon Postgres connection string | yes |
| `TEACHER_USERNAME` | teacher login name | yes |
| `TEACHER_PASSWORD` | initial teacher password. Once the teacher changes it inside the platform (email code), the scrypt hash in `auth_meta.pw_hash` takes over and this value is ignored. | yes |
| `SESSION_SECRET` | long random string for signing cookies | yes |
| `GEMINI_API_KEY` | free Google AI Studio key for smart import | optional |
| `AI_GATEWAY_API_KEY`, `AI_MODEL` | alternative AI provider | optional |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Gmail + app password for backups, login codes, alerts | optional (without it: no 2-step code) |
| `BACKUP_EMAIL` | where backups go (default GMAIL_USER) | optional |
| `CRON_SECRET` | protects `/api/cron/backup` | optional |

If the 4 required ones are missing the page runs in local (unprotected) mode.

---

## 7. Deploy / move to another host

1. Push the folder to a GitHub repo.
2. Vercel → New Project → import repo (no build command needed; `vercel.json` handles it).
3. Storage → connect Neon (adds `DATABASE_URL`), add the other env vars, redeploy.
4. Data: either keep the same Neon DB (data stays), or log in as teacher → Settings → restore the full backup file (`.json` from the weekly email).

The site has no build step. To run locally you need Node 18+ and a Postgres; the handlers use Vercel's `(req,res)` style (`res.status().json()`).

---

## 8. How to work safely on this project (checklist for the AI)

- Read the relevant part of `index.html` before editing; it's big — search by function name.
- Keep Arabic UI, RTL, existing styles and icons.
- **Every release: bump `<meta name="build">` in `index.html`** — installed apps compare it with the site and update themselves.
- After edits: syntax-check (`node --check` on server files; extract and check the `<script>` of index.html), test the flow in a browser (Playwright) with a local Postgres if possible.
- Check: teacher login, saving grades, print, student login, exam start/submit, backup — still work.
- Commit with a clear message, push to `main`, confirm the Vercel deployment is READY, open the live site.
- Explain the result to the owner in short Iraqi Arabic.

- **سلوك الطالب**: الخصم يعمل في السجل المختار `behavior.reg` (الأساسي `grades` أو `x:<id>`) والعمود `behavior.col`. الدرجة المكتوبة لا تتغير؛ الخصم عند العرض والتقرير والطباعة وبطاقة الطالب (`lib/core.js` والنسخة المحلية في index.html).

- **تبويب سجل الدرجات الأساسي** مخفي تلقائياً عند وجود سجل مضاف (`mainHid`)؛ بياناته باقية في `d.grades` ويظهر من الإعدادات (`d.showMain`).

- **شريط الأدوات الواحد** `.gbar` في صفحات السجل والتقرير: تصفية + أزرار + قائمة «المزيد»؛ ورقة الدرجات `#gs-wrap` تتمرر داخلياً برأس ثابت على الحاسبة، وموضعها محفوظ في `state.gsY`.

- **الأسئلة التحريرية ونماذج الأسئلة** (`papers`, `secPapers`): `d.wBank` = أسئلة تحريرية {type: def|list|exp|cmp|why|fill, text, answer, group} منفصلة عن `d.questions` (لا تدخل الاختبارات الإلكترونية). `d.papers` = امتحانات ورقية (m1/m2/mid/fin) تحفظ نسخة من الأسئلة (`ppSnap`)، `d.paperTpl` = توزيع اعتمده المدرّس، والمحذوف في `wTrash`/`papersTrash`. `bankImport` يستورد ملف `{kind:"ctp-bank",items:[…]}` إضافةً بلا تكرار. لا تضع أسئلة أو أجوبة داخل المستودع: المستودع عام والطلاب يستطيعون قراءته.

- **الاستيراد الذكي** (`bankPick` → `biOpen/biRun/biAdd`، الخادم `lib/handlers/ai-bank.js` على `/api/ai/bank`): PDF أو صور تُحوَّل في المتصفح إلى صور (`pdf.min.js` 3.11 مع `isEvalSupported:false`) وتُرسل 3 صفحات في كل طلب؛ وملفات Word/Excel نصاً. يرجع النوع والجواب والموضوع والصفحة، ولا يُضاف شيء إلا بعد مراجعة المدرّس. `q.pg` = صفحة الكتاب، و`qGroups[].p1/p2` = مدى المجموعة، و`pp.p1/p2` = صفحات الامتحان (`ppInPg`). أسماء مجموعات الصف تبدأ باسمه: «الرابع — …» (`stageGroups`).
- `ppFit`: يوازن الورقة تلقائياً بحسب المتوفر (يعوّض النوع الناقص ويبقي المجموع 60). شاشة `ppForm` بسيطة عمداً: لا تُرجع إليها رسائل «البنك لا يكفي».
- **منع التكرار** (`ppPlan`/`ppPicker`): حصة مستقلة لكل نموذج من كل نوع، وتجنّب المتشابه بالصياغة (`ppSim`) وما سبق في امتحانات محفوظة. `paper.sheet` = الجواب على ورقة الأسئلة (افتراضي للشهري): أسطر `.wl` يكمل `fitPaper` عددها حتى تمتلئ صفحة A4.
- **الفراغات** (`fill` في `d.wBank`): مكان الفراغ `______` في النص (`FILL_RE`) ويُطبع نقاطاً. للأوراق فقط لا للاختبارات الإلكترونية. `ppMix` يقسم سؤال صح/خطأ إلى فرعين (صح وخطأ + فراغات) بالدرجة نفسها، وزر «أسئلة الفراغات» في `ppForm`.
- **شاشة بنك الأسئلة** (`secQuestions`): صف ← فصل ← درس ← نوع، وتجمع `d.questions` و`d.wBank` في قائمة واحدة. الصف والفصل يُقرآن من اسم المجموعة «الرابع — و1 ف2: …» عبر `qgInfo`. قوائم اختيار الدرس من `qgOpts`.
- **قوالب شكل ورقة الامتحان** (`DZ_LIST`, `dzParts`, `ppPage`, محرر `dzEditor`، معرض `dzPick`): 20 قالباً جاهزاً في الكود + قوالب المدرّس في `d.paperDesigns` (المحذوف في `d.paperDesignsTrash`). القالب = شكل عام (`lay/fr/hl/tt/qh/qm/sep/ns/ft/mt/ac`) + أسطر `{z,t,b,s,a}` في مناطق `t r c l i n e f`، والكلمات `{المدرسة}` `{العنوان}`… تُملأ تلقائياً، وعبارات الأسئلة في `hd`. الورقة تحفظ `p.dz` ونسخة `p.dzS`؛ ورقة بلا `p.dz` = «الرسمي الكلاسيكي» وهو الشكل القديم نفسه حرفياً (لا تضف CSS للقيم الافتراضية). `d.paperDesign` آخر قالب اختاره المدرّس. التحريك بالسحب (pointer events: `dzDown`) في القائمة والمعاينة، وبالأسهم ▲▼ بين المناطق.
