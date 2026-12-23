const Notification = require('../models/Notification');
const User = require('../models/User');
const Client = require('../models/Client');
const { messaging, getFirebaseInitError } = require('../config/firebase');

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
]);

const buildFcmPayload = ({
  token,
  title,
  message,
  type,
  link,
  notificationId,
  recipientId,
  clientSlug,
  extraData = {},
}) => {
  const stringifiedExtra = {};
  if (extraData && typeof extraData === 'object') {
    Object.entries(extraData).forEach(([k, v]) => {
      if (v !== undefined && v !== null) {
        stringifiedExtra[k] = String(v);
      }
    });
  }

  return {
    token,
    notification: {
      title: String(title),
      body: String(message),
    },
    data: {
      title: String(title),
      message: String(message),
      type: String(type || 'alert'),
      link: String(link || '/dashboard'),
      notificationId: String(notificationId || ''),
      recipientId: String(recipientId || ''),
      clientSlug: String(clientSlug || ''),
      ...stringifiedExtra,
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
  };
};

const clearStaleFcmTokens = async (userIds) => {
  if (!userIds || userIds.length === 0) return;
  await User.updateMany({ _id: { $in: userIds } }, { $set: { fcmToken: '' } });
  console.log(`Cleared ${userIds.length} stale FCM token(s).`);
};

/**
 * Utility to send notifications (in-app DB + FCM push).
 * Supports single `recipient`, an array of `recipients`, or `recipientRoles` scoped by `clientId`.
 * Sends per-user FCM payloads with explicit `recipientId` & `notificationId` to prevent cross-user leakage.
 */
const sendNotification = async ({
  recipient,
  recipients: explicitRecipients,
  sender,
  clientId,
  clientSlug: explicitClientSlug,
  title,
  message,
  type,
  link,
  recipientRoles,
  extraData,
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

    // Resolve clientSlug once for FCM data payload
    let resolvedSlug = explicitClientSlug || '';
    if (!resolvedSlug && clientId) {
      const clientDoc = await Client.findById(clientId).select('slug').lean();
      resolvedSlug = clientDoc?.slug || '';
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

    const insertedDocs = await Notification.insertMany(notificationDocs);
    const notifIdByRecipient = new Map(
      insertedDocs.map((doc) => [String(doc.recipient), String(doc._id)])
    );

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

    // Send individually so each push carries its own recipientId & notificationId
    const staleUserIds = [];
    const errors = [];

    const sendResults = await Promise.allSettled(
      validUsers.map(async (targetUser) => {
        const uid = String(targetUser._id);
        const payload = buildFcmPayload({
          token: targetUser.fcmToken.trim(),
          title,
          message,
          type,
          link,
          notificationId: notifIdByRecipient.get(uid) || '',
          recipientId: uid,
          clientSlug: resolvedSlug,
          extraData,
        });

        try {
          const messageId = await messaging.send(payload);
          return { ok: true, messageId };
        } catch (fcmError) {
          const code = fcmError.code || 'messaging/unknown-error';
          const errText = `${code}: ${fcmError.message}`;
          if (INVALID_FCM_ERROR_CODES.has(fcmError.code)) {
            staleUserIds.push(targetUser._id);
          }
          return { ok: false, error: errText };
        }
      })
    );

    for (const item of sendResults) {
      if (item.status === 'fulfilled' && item.value.ok) {
        result.successCount += 1;
        if (!result.messageId) result.messageId = item.value.messageId;
      } else {
        result.failureCount += 1;
        const errMsg = item.status === 'fulfilled' ? item.value.error : item.reason?.message;
        if (errMsg) errors.push(errMsg);
      }
    }

    result.fcmSent = result.successCount > 0;
    if (!result.fcmSent && errors.length > 0) {
      result.fcmError = errors[0];
    }

    if (staleUserIds.length > 0) {
      await clearStaleFcmTokens(staleUserIds);
    }

    if (validUsers.length === 1) {
      if (result.fcmSent) {
        console.log(`FCM single send succeeded: ${result.messageId}`);
      } else {
        console.error('FCM single send failed:', result.fcmError);
      }
    } else {
      console.log(`FCM batch sent: ${result.successCount} sent. ${result.failureCount} failed.`);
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
