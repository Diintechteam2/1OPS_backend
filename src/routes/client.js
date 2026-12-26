const express = require('express');
const clientController = require('../controllers/clientController');
const authMiddleware = require('../middleware/auth');
const adminOnlyMiddleware = require('../middleware/adminOnly');
const clientSlugVerification = require('../middleware/clientSlugVerification');
const leavePolicyController = require('../controllers/leavePolicyController');
const leadController = require('../controllers/leadController');
const trainingController = require('../controllers/trainingController');
const { profilePhotoUpload, workReportImageUpload } = require('../middleware/imageUpload');
const router = express.Router({ mergeParams: true });

router.use(authMiddleware, clientSlugVerification, adminOnlyMiddleware);

// Employee Management
router.get('/employees', clientController.getEmployees);
router.get('/employees/:id', clientController.getEmployeeById);
router.post('/employees', clientController.onboardEmployee);
router.put('/employees/:id', clientController.updateEmployee);
router.put('/employees/:id/activate', clientController.activateEmployee);
router.put('/employees/:id/deactivate', clientController.deactivateEmployee);
router.delete('/employees/:id', clientController.deactivateEmployee);
router.delete('/employees/:id/permanent', clientController.deleteEmployeePermanently);
router.put('/employees/:id/profile-photo', profilePhotoUpload.single('photo'), clientController.uploadEmployeeProfilePhoto);
router.delete('/employees/:id/profile-photo', clientController.deleteEmployeeProfilePhoto);

// Attendance Management
router.get('/attendance', clientController.getAllAttendance);
router.get('/attendance/report', clientController.getAttendanceReport);
router.get('/attendance/employee-summary/:userId', clientController.getEmployeeAttendanceSummary);
router.put('/attendance/:id', clientController.correctAttendance);
router.delete('/attendance/:id/selfie', clientController.deleteAttendanceSelfie);

// Leave Management
router.get('/leaves', clientController.getAllLeaves);
router.put('/leaves/:id/approve', clientController.approveLeave);
router.put('/leaves/:id/reject', clientController.rejectLeave);

// Leave Policy Management
router.get('/leaves/policies', leavePolicyController.getLeavePolicies);
router.post('/leaves/policies', leavePolicyController.createLeavePolicy);
router.put('/leaves/policies/:id', leavePolicyController.updateLeavePolicy);
router.delete('/leaves/policies/:id', leavePolicyController.deleteLeavePolicy);

// WFH Management
router.get('/wfh', clientController.getAllWfh);
router.put('/wfh/:id/approve', clientController.approveWfh);
router.put('/wfh/:id/reject', clientController.rejectWfh);

// Correction Management
router.get('/corrections', clientController.getAllCorrections);
router.put('/corrections/:id/approve', clientController.approveCorrection);
router.put('/corrections/:id/reject', clientController.rejectCorrection);

// Feedback Management
router.get('/feedbacks', clientController.getAllFeedbacks);
router.put('/feedbacks/:id/reply', clientController.replyFeedback);
router.put('/feedbacks/:id/resolve', clientController.resolveFeedback);

// Work Reports
router.get('/work-reports', clientController.getAllWorkReports);
router.put(
  '/work-reports/:id/review',
  (req, res, next) => {
    if (req.is('multipart/form-data')) {
      return workReportImageUpload.array('attachments', 5)(req, res, next);
    }
    return next();
  },
  clientController.reviewWorkReport
);

// Calling Leads (Admin/HR View)
router.get('/leads', leadController.getAllLeads);

// Policy Management
router.get('/policy', clientController.getPolicies);
router.post('/policy', clientController.createPolicy);
router.put('/policy/:id', clientController.updatePolicy);
router.delete('/policy/:id', clientController.deletePolicy);

// Training Videos (Admin/HR Management)
router.post('/trainings/upload-url', trainingController.createUploadUrl);
router.post('/trainings', trainingController.createTraining);
router.get('/trainings', trainingController.getAllTrainings);
router.put('/trainings/:id', trainingController.updateTraining);
router.delete('/trainings/:id', trainingController.deleteTraining);
router.get('/trainings/:id/progress', trainingController.getTrainingProgressReport);

// Admin Dashboard Summary Stats
router.get('/dashboard', clientController.getAdminStats);

// Pending Registrations Approvals
router.get('/registrations', clientController.getPendingRegistrations);
router.put('/registrations/:id/approve', clientController.approveRegistration);
router.put('/registrations/:id/reject', clientController.rejectRegistration);

module.exports = router;
