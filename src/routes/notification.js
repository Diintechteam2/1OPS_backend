const express = require('express');
const notificationController = require('../controllers/notificationController');
const authMiddleware = require('../middleware/auth');
const clientSlugVerification = require('../middleware/clientSlugVerification');
const router = express.Router({ mergeParams: true });

// Protect all notification routes
router.use(authMiddleware, clientSlugVerification);

router.get('/', notificationController.getNotifications);
router.patch('/read-all', notificationController.markAllAsRead);
router.patch('/:id/read', notificationController.markAsRead);
router.post('/fcm-token', notificationController.saveFcmToken);
router.delete('/fcm-token', notificationController.deleteFcmToken);
router.delete('/clear-all', notificationController.clearAllNotifications);
router.delete('/', notificationController.clearAllNotifications);
router.delete('/:id', notificationController.deleteNotification);
router.post('/test', notificationController.sendTestNotification);

module.exports = router;
