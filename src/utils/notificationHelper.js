const Notification = require('../models/Notification');
const User = require('../models/User');
const { messaging } = require('../config/firebase');

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Utility to send notifications (in-app DB + FCM push).
 * Supports single `recipient`, an array of `recipients`, or `recipientRoles` scoped by `clientId`.
 */
const sendNotification = async ({
  recipient,
  recipients: explicitRecipients,
  sender,
  clientId,
  title,
  message,
  type,
  link,
  recipientRoles,
}) => {
  try {
    let recipients = [];

    if (Array.isArray(explicitRecipients) && explicitRecipients.length > 0) {
      recipients = explicitRecipients;
    } else if (recipient) {
      recipients.push(recipient);
    } else if (recipientRoles && recipientRoles.length > 0 && clientId) {
      const targetUsers = await User.find({
        clientId,
        role: { $in: recipientRoles },
        isActive: true,
      }).select('_id');
      recipients = targetUsers.map((u) => u._id);
    }

    // Deduplicate recipient IDs
    const uniqueRecipients = Array.from(new Set(recipients.map((id) => String(id))));
    if (uniqueRecipients.length === 0) return;

    const notificationDocs = uniqueRecipients.map((rec) => ({
      recipient: rec,
      sender: sender || null,
      clientId: clientId || null,
      title,
      message,
      type: type || 'alert',
      link: link || '',
      isRead: false,
    }));

    await Notification.insertMany(notificationDocs);

    // Dynamic FCM Push Notifications Integration
    const usersWithTokens = await User.find({
      _id: { $in: uniqueRecipients },
      fcmToken: { $ne: '', $exists: true },
    }).select('_id fcmToken');

    const fcmTokens = usersWithTokens.map((u) => u.fcmToken).filter(Boolean);

    if (messaging && fcmTokens.length > 0) {
      try {
        const payload = {
          tokens: fcmTokens,
          notification: {
            title,
            body: message,
          },
          data: {
            type: type || 'alert',
            link: link || '',
          },
          android: {
            notification: {
              clickAction: 'FLUTTER_NOTIFICATION_CLICK',
              sound: 'default',
            },
          },
        };

        const response = await messaging.sendEachForMulticast(payload);
        console.log(`FCM Multicast sent: ${response.successCount} sent. ${response.failureCount} failed.`);

        // Clean up invalid/expired FCM tokens automatically
        if (response.failureCount > 0 && Array.isArray(response.responses)) {
          const staleUserIds = [];
          response.responses.forEach((resp, idx) => {
            if (!resp.success && resp.error && INVALID_FCM_ERROR_CODES.has(resp.error.code)) {
              staleUserIds.push(usersWithTokens[idx]._id);
            }
          });
          if (staleUserIds.length > 0) {
            await User.updateMany({ _id: { $in: staleUserIds } }, { $set: { fcmToken: '' } });
            console.log(`Cleared ${staleUserIds.length} stale FCM token(s).`);
          }
        }
      } catch (fcmError) {
        console.error('FCM push notification delivery failed:', fcmError.message);
      }
    }
  } catch (error) {
    console.error('sendNotification helper error:', error.message);
  }
};

module.exports = {
  sendNotification,
};
