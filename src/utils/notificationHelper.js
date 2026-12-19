const Notification = require('../models/Notification');
const User = require('../models/User');
const { messaging, getFirebaseInitError } = require('../config/firebase');

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const buildFcmBasePayload = ({ title, message, type, link }) => ({
  notification: {
    title: String(title),
    body: String(message),
  },
  data: {
    title: String(title),
    message: String(message),
    type: String(type || 'alert'),
    link: String(link || '/dashboard'),
  },
  android: {
    priority: 'high',
    notification: {
      channelId: 'high_importance_channel',
      priority: 'max',
      defaultSound: true,
    },
  },
  apns: {
    payload: {
      aps: {
        sound: 'default',
      },
    },
  },
});

const clearStaleFcmTokens = async (userIds) => {
  if (!userIds || userIds.length === 0) return;
  await User.updateMany({ _id: { $in: userIds } }, { $set: { fcmToken: '' } });
  console.log(`Cleared ${userIds.length} stale FCM token(s).`);
};

/**
 * Utility to send notifications (in-app DB + FCM push).
 * Supports single `recipient`, an array of `recipients`, or `recipientRoles` scoped by `clientId`.
 * Returns delivery summary: { fcmSent, successCount, failureCount, messageId, fcmError }.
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
  const result = {
    fcmSent: false,
    successCount: 0,
    failureCount: 0,
    messageId: null,
    fcmError: null,
  };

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

    const uniqueRecipients = Array.from(new Set(recipients.map((id) => String(id))));
    if (uniqueRecipients.length === 0) {
      result.fcmError = 'No target recipients found.';
      return result;
    }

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

    const usersWithTokens = await User.find({
      _id: { $in: uniqueRecipients },
      fcmToken: { $ne: '', $exists: true },
    }).select('_id fcmToken');

    const validUsers = usersWithTokens.filter((u) => u.fcmToken && u.fcmToken.trim() !== '');
    if (validUsers.length === 0) {
      result.fcmError = 'No FCM token registered for recipient(s).';
      return result;
    }

    if (!messaging) {
      result.fcmError = getFirebaseInitError() || 'Firebase Admin SDK is not initialized.';
      console.error('FCM skipped:', result.fcmError);
      return result;
    }

    const basePayload = buildFcmBasePayload({ title, message, type, link });

    if (validUsers.length === 1) {
      const targetUser = validUsers[0];
      try {
        const messageId = await messaging.send({
          token: targetUser.fcmToken.trim(),
          ...basePayload,
        });
        result.fcmSent = true;
        result.successCount = 1;
        result.messageId = messageId;
        console.log(`FCM single send succeeded: ${messageId}`);
      } catch (fcmError) {
        const code = fcmError.code || 'messaging/unknown-error';
        result.failureCount = 1;
        result.fcmError = `${code}: ${fcmError.message}`;
        console.error('FCM single send failed:', result.fcmError);
        if (INVALID_FCM_ERROR_CODES.has(fcmError.code)) {
          await clearStaleFcmTokens([targetUser._id]);
        }
      }
      return result;
    }

    // Multiple recipients: multicast
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: validUsers.map((u) => u.fcmToken.trim()),
        ...basePayload,
      });

      result.successCount = response.successCount;
      result.failureCount = response.failureCount;
      result.fcmSent = response.successCount > 0;

      console.log(`FCM Multicast sent: ${response.successCount} sent. ${response.failureCount} failed.`);

      if (Array.isArray(response.responses)) {
        const firstSuccess = response.responses.find((r) => r.success && r.messageId);
        if (firstSuccess) result.messageId = firstSuccess.messageId;

        const staleUserIds = [];
        const errors = [];
        response.responses.forEach((resp, idx) => {
          if (!resp.success && resp.error) {
            errors.push(`${resp.error.code || 'unknown'}: ${resp.error.message}`);
            if (INVALID_FCM_ERROR_CODES.has(resp.error.code)) {
              staleUserIds.push(validUsers[idx]._id);
            }
          }
        });

        if (errors.length > 0 && !result.fcmSent) {
          result.fcmError = errors[0];
        }
        if (staleUserIds.length > 0) {
          await clearStaleFcmTokens(staleUserIds);
        }
      }
    } catch (fcmError) {
      result.failureCount = validUsers.length;
      result.fcmError = `${fcmError.code || 'messaging/multicast-error'}: ${fcmError.message}`;
      console.error('FCM push notification delivery failed:', result.fcmError);
    }

    return result;
  } catch (error) {
    result.fcmError = error.message;
    console.error('sendNotification helper error:', error.message);
    return result;
  }
};

module.exports = {
  sendNotification,
};
