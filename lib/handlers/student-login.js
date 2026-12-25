import { guard, run, body, stuGate, trustStudentDevice, sql, loadData, studentByCode, classExams, takenIds } from '../core.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  await run(res, async () => {
    const [g, d] = await Promise.all([stuGate(req, body(req)), loadData()]);
    if (g.blocked) return res.status(429).json({ error: 'محاولات خاطئة كثيرة — انتظر 10 دقائق' });
    const st = studentByCode(d, body(req).code);
    if (!st) { await g.miss(); return res.status(404).json({ error: 'كود الطالب غير موجود' }); }
    trustStudentDevice(req, res);

    // إن لم يوجد اختبار متاح تُرجع قائمة فارغة، فيفتح المتصفح صفحة درجات الطالب
    const taken = await takenIds(st.id);
    let avail = classExams(d, st).filter(x => !taken.has(x.id));
    // المدرّس أخفى الاختبارات: لا يظهر اختبار جديد، لكن من بدأ اختباراً فعلاً يستطيع إكماله
    const examsOn = !(d.portal && d.portal.examsOn === false);
    if (!examsOn && avail.length) {
      const started = new Set((await sql()`SELECT exam_id FROM attempts WHERE student_id = ${st.id}`).map(x => x.exam_id));
      avail = avail.filter(x => started.has(x.id));
    }

    res.status(200).json({
      student: { id: st.id, name: st.name },
      exams: avail.map(x => ({ id: x.id, title: x.title, duration: x.duration })),
      // اختبارات مفعّلة سبق أن سلّمها الطالب: يظهر له «أنت ممتحن» بدل الاختبار
      done: classExams(d, st).filter(x => taken.has(x.id)).map(x => ({ id: x.id, title: x.title })),
      ...(() => { const P = Object.assign({ grades: true, school: false, exams: true, visible: true, lockDuringExam: false }, d.portal || {});
        return { examsOn, gradesOn: P.visible !== false && !!(P.grades || P.exams || (d.extraRegs || []).some(x => !x.deleted && P['reg_' + x.id])), lockDuringExam: !!P.lockDuringExam }; })()
    });
  });
}
