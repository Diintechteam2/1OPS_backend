const express = require('express');
const attendanceController = require('../controllers/attendanceController');
const authMiddleware = require('../middleware/auth');
const clientSlugVerification = require('../middleware/clientSlugVerification');
const { selfieUpload } = require('../middleware/imageUpload');
const router = express.Router({ mergeParams: true });

// Both auth and client slug must be verified
router.use(authMiddleware, clientSlugVerification);

router.post('/mark-in', selfieUpload.single('selfie'), attendanceController.markIn);
router.put('/mark-out', selfieUpload.single('selfie'), attendanceController.markOut);
router.get('/today', attendanceController.getTodayAttendance);
router.get('/history', attendanceController.getHistory);
router.get('/stats', attendanceController.getStats);

module.exports = router;
