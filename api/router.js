/*
  دالة خادم واحدة لكل المنصة.
  خطة Vercel المجانية تسمح بـ 12 دالة فقط لكل نشر، فكل المسارات (/api/...) تمر من هنا
  وتُوزَّع على ملفاتها داخل lib/handlers. يمكن إضافة مسارات جديدة بلا حدود.
*/
import data from '../lib/handlers/data.js';
import history from '../lib/handlers/history.js';
import live from '../lib/handlers/live.js';
import login from '../lib/handlers/login.js';
import logout from '../lib/handlers/logout.js';
import monitor from '../lib/handlers/monitor.js';
import session from '../lib/handlers/session.js';
import sGrades from '../lib/handlers/student-grades.js';
import sLogin from '../lib/handlers/student-login.js';
import sProgress from '../lib/handlers/student-progress.js';
import sPulse from '../lib/handlers/student-pulse.js';
import sReview from '../lib/handlers/student-review.js';
import sStart from '../lib/handlers/student-start.js';
import sSubmit from '../lib/handlers/student-submit.js';
import aiImport from '../lib/handlers/ai-import.js';
import aiBank from '../lib/handlers/ai-bank.js';
import passkey from '../lib/handlers/passkey.js';
import img from '../lib/handlers/img.js';
import backup from '../lib/handlers/backup.js';
import archive from '../lib/handlers/archive.js';
import { mailNow, cron as backupCron } from '../lib/handlers/backup-mail.js';
import security from '../lib/handlers/security.js';
import resTrash from '../lib/handlers/results-trash.js';
import { loadGen } from '../lib/core.js';

// القراءة الذكية قد تستغرق عشرات الثواني
export const config = { maxDuration: 60 };

const ROUTES = {
  'passkey': passkey, 'ai/import': aiImport, 'ai/bank': aiBank, 'img': img, 'backup': backup, 'archive': archive, 'backup/mail': mailNow, 'cron/backup': backupCron, 'data': data, 'history': history, 'live': live, 'login': login, 'logout': logout, 'monitor': monitor, 'session': session, 'security': security, 'results/trash': resTrash,
  'student/grades': sGrades, 'student/login': sLogin, 'student/progress': sProgress, 'student/pulse': sPulse,
  'student/review': sReview, 'student/start': sStart, 'student/submit': sSubmit
};

export default async function handler(req, res) {
  const q = req.query || {};
  let p = Array.isArray(q.__p) ? q.__p.join('/') : (q.__p || '');
  if (!p) p = String(req.url || '').split('?')[0].replace(/^\/api\/?/, '');
  p = String(p).replace(/^\/+|\/+$/g, '').replace(/\.js$/, '');
  delete q.__p;
  const h = ROUTES[p];
  if (!h) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).json({ error: 'مسار غير موجود' }); }
  // قياس زمن المعالجة داخل الخادم (يظهر في أدوات المطوّر) للتمييز بين بطء الإنترنت وبطء الخادم
  const t0 = Date.now(), sh = res.setHeader.bind(res);
  res.setHeader = (k, v) => sh(k, v);
  const j0 = res.json && res.json.bind(res);
  if (j0) res.json = o => { try { if (!res.headersSent) sh('Server-Timing', 'app;dur=' + (Date.now() - t0)); } catch (e) {} return j0(o); };
  // مسارات الطالب لا تحتاج التحقق من جلسة المدرّس: لا استعلام إضافي
  if (!p.startsWith('student/')) { try { await loadGen(); } catch (e) {} }
  return h(req, res);
}
