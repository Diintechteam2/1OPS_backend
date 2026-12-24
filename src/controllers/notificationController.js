const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');
const sendResponse = require('../utils/sendResponse');
const { sendNotification } = require('../utils/notificationHelper');

// Fetch notifications for the logged-in user
exports.getNotifications = async (req, res, next) => {
  try {
    const userId = req.user._id;
    const notifications = await Notification.find({ recipient: userId, clientId: req.clientId })
      .populate('sender', 'name email role profileImageUrl')
      .sort({ createdAt: -1 })
      .limit(100);

    return sendResponse(res, 200, true, 'Notifications fetched successfully', notifications);
  } catch (error) {
    next(error);
  }
};

// Mark a specific notification as read
exports.markAsRead = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user._id;

    const notification = await Notification.findOneAndUpdate(
      { _id: id, recipient: userId },
      { isRead: true },
      { new: true }
    );

    if (!notification) {
      return sendResponse(res, 404, false, 'Notification not found.');
    }

    return sendResponse(res, 200, true, 'Notification marked as read', notification);
  } catch (error) {
    next(error);
  }
};

// Mark all user notifications as read
exports.markAllAsRead = async (req, res, next) => {
  try {
    const userId = req.user._id;

    await Notification.updateMany(
      { recipient: userId, clientId: req.clientId, isRead: false },
      { isRead: true }
    );

    return sendResponse(res, 200, true, 'All notifications marked as read successfully.');
  } catch (error) {
    next(error);
  }
};

// Delete a single notification (strictly scoped to authenticated user & client tenant)
exports.deleteNotification = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid notification ID format.');
    }

    const deleted = await Notification.findOneAndDelete({
      _id: id,
      clientId: req.clientId,
      recipient: req.user._id,
    });

    if (!deleted) {
      return sendResponse(res, 404, false, 'Notification not found.');
    }

    return sendResponse(res, 200, true, 'Notification deleted successfully', {
      _id: String(deleted._id),
    });
  } catch (error) {
    next(error);
  }
};

// Clear all notifications for the logged-in user & client tenant
exports.clearAllNotifications = async (req, res, next) => {
  try {
    const result = await Notification.deleteMany({
      clientId: req.clientId,
      recipient: req.user._id,
    });

    return sendResponse(res, 200, true, 'All notifications cleared successfully', {
      deletedCount: result.deletedCount || 0,
    });
  } catch (error) {
    next(error);
  }
};

// Save mobile device FCM Token (enforces atomic 1-token-to-1-user ownership across all tenants)
exports.saveFcmToken = async (req, res, next) => {
  try {
    const cleanToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
    if (!cleanToken) {
      return sendResponse(res, 400, false, 'FCM token is required.');
    }

    const userId = req.user._id;

    // 1. Remove this token from ALL other users across ALL clients to prevent cross-user leaks
    await User.updateMany(
      { _id: { $ne: userId }, fcmToken: cleanToken },
      { $set: { fcmToken: '' } }
    );

    // 2. Assign token to the current authenticated user
    await User.findByIdAndUpdate(userId, { $set: { fcmToken: cleanToken } });

    return sendResponse(res, 200, true, 'FCM token saved successfully.');
  } catch (error) {
    next(error);
  }
};

// Remove mobile device FCM Token on logout
exports.deleteFcmToken = async (req, res, next) => {
  try {
    const cleanToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
    const userId = req.user._id;

    if (cleanToken) {
      await User.updateMany(
        { $or: [{ _id: userId, fcmToken: cleanToken }, { fcmToken: cleanToken }] },
        { $set: { fcmToken: '' } }
      );
    } else {
      await User.findByIdAndUpdate(userId, { $set: { fcmToken: '' } });
    }

    return sendResponse(res, 200, true, 'FCM token removed.');
  } catch (error) {
    next(error);
  }
};

// Trigger a test notification (in-app + FCM push) for the logged-in user
exports.sendTestNotification = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).select('fcmToken');
    const hasFcmToken = Boolean(user?.fcmToken && user.fcmToken.trim() !== '');

    const delivery = await sendNotification({
      recipient: req.user._id,
      clientId: req.clientId,
      title: 'Test Notification',
      message: 'Your 1OPS notification channel is active and working.',
      type: 'alert',
      link: '/dashboard',
    });

    const responseMessage = delivery.fcmSent
      ? 'Test notification sent via FCM.'
      : 'Notification saved in DB, but FCM push delivery failed.';

    return sendResponse(res, 200, true, responseMessage, {
      hasFcmToken,
      fcmSent: delivery.fcmSent,
      messageId: delivery.messageId,
      fcmError: delivery.fcmError,
    });
  } catch (error) {
    next(error);
  }
};
