const express = require('express');
const workReportController = require('../controllers/workReportController');
const authMiddleware = require('../middleware/auth');
const clientSlugVerification = require('../middleware/clientSlugVerification');
const { workReportImageUpload } = require('../middleware/imageUpload');
const router = express.Router({ mergeParams: true });

router.use(authMiddleware, clientSlugVerification);

// Conditionally run multer only for multipart/form-data requests so application/json continues seamlessly
const maybeUploadImages = (req, res, next) => {
  if (req.is('multipart/form-data')) {
    return workReportImageUpload.array('attachments', 5)(req, res, next);
  }
  return next();
};

router.post('/submit', maybeUploadImages, workReportController.submitReport);
router.get('/my-reports', workReportController.getMyReports);
router.get('/history', workReportController.getMyReports);
router.get('/today', workReportController.checkTodayReportStatus);
router.get('/:id', workReportController.getReportById);
router.put('/:id', maybeUploadImages, workReportController.updateReport);

module.exports = router;
