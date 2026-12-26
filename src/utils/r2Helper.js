const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME || '1ops';

// Validate credentials
const isR2Configured = () => {
  return !!(
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_ENDPOINT
  );
};

// Initialize S3Client for R2
let s3Client = null;
if (isR2Configured()) {
  s3Client = new S3Client({
    region: 'auto',
    endpoint: process.env.R2_ENDPOINT,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
} else {
  console.warn('Cloudflare R2 storage credentials are not fully configured in backend .env');
}

/**
 * Upload buffer content to Cloudflare R2
 * @param {Buffer} fileBuffer - File raw content buffer
 * @param {string} fileKey - Key (path) under which file is stored in bucket
 * @param {string} mimeType - File mime content type
 */
const uploadToR2 = async (fileBuffer, fileKey, mimeType) => {
  if (!s3Client) {
    throw new Error('R2 Client is not configured. Check env credentials.');
  }

  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
    Body: fileBuffer,
    ContentType: mimeType,
  });

  await s3Client.send(command);
  return fileKey;
};

/**
 * Generate a secure, temporary, download URL for a file stored in R2
 * @param {string} fileKey - Key of the object in R2
 * @param {string} originalName - Name with which file will download
 * @param {number} expirySeconds - Time in seconds until URL expires
 */
const getPresignedUrlFromR2 = async (fileKey, originalName, expirySeconds = 300) => {
  if (!s3Client) {
    throw new Error('R2 Client is not configured. Check env credentials.');
  }

  // Use ResponseContentDisposition to force file download with original filename
  const command = new GetObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
    ResponseContentDisposition: `attachment; filename="${encodeURIComponent(originalName)}"`,
  });

  return await getSignedUrl(s3Client, command, { expiresIn: expirySeconds });
};

/**
 * Generate a temporary inline-viewable URL for an image/file stored in R2
 * @param {string} fileKey - Key of the object in R2
 * @param {number} expirySeconds - Time in seconds until URL expires
 */
const getInlineUrlFromR2 = async (fileKey, expirySeconds = 3600) => {
  if (!fileKey) return '';
  if (fileKey.startsWith('http://') || fileKey.startsWith('https://')) {
    return fileKey;
  }
  if (process.env.R2_PUBLIC_URL) {
    const base = process.env.R2_PUBLIC_URL.replace(/\/+$/, '');
    return `${base}/${fileKey}`;
  }
  if (!s3Client) {
    return '';
  }

  const command = new GetObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
  });

  return await getSignedUrl(s3Client, command, { expiresIn: expirySeconds });
};

/**
 * Delete a file object from Cloudflare R2
 * @param {string} fileKey - Key of the object to delete
 */
const deleteFromR2 = async (fileKey) => {
  if (!fileKey || fileKey.startsWith('http://') || fileKey.startsWith('https://')) {
    return;
  }
  if (!s3Client) {
    throw new Error('R2 Client is not configured. Check env credentials.');
  }

  const command = new DeleteObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
  });

  await s3Client.send(command);
};

/**
 * Resolve profileImageUrl from profileImageKey on a user object (mutates plain object or clones Mongoose doc)
 */
const resolveUserProfilePhoto = async (userDoc) => {
  if (!userDoc) return userDoc;
  const obj = typeof userDoc.toObject === 'function' ? userDoc.toObject() : { ...userDoc };
  if (obj.profileImageKey) {
    try {
      obj.profileImageUrl = await getInlineUrlFromR2(obj.profileImageKey);
    } catch (err) {
      console.error('Failed to resolve profileImageKey:', err.message);
    }
  }
  return obj;
};

/**
 * Resolve checkInSelfieUrl and checkOutSelfieUrl on an attendance record
 */
const resolveAttendanceSelfies = async (attDoc) => {
  if (!attDoc) return attDoc;
  const obj = typeof attDoc.toObject === 'function' ? attDoc.toObject() : { ...attDoc };
  const [inUrl, outUrl] = await Promise.all([
    obj.checkInSelfie ? getInlineUrlFromR2(obj.checkInSelfie).catch(() => '') : Promise.resolve(''),
    obj.checkOutSelfie ? getInlineUrlFromR2(obj.checkOutSelfie).catch(() => '') : Promise.resolve(''),
  ]);
  obj.checkInSelfieUrl = inUrl;
  obj.checkOutSelfieUrl = outUrl;
  return obj;
};

/**
 * Normalize an attachment array (supports new object format and legacy string entries)
 * and generate fresh 1-hour presigned URLs for every item.
 */
const resolveAttachmentList = async (attachments = []) => {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];

  return Promise.all(
    attachments.map(async (item) => {
      if (typeof item === 'string') {
        const url = await getInlineUrlFromR2(item).catch(() => '');
        return {
          key: item,
          url,
          fileName: item.split('/').pop() || 'attachment',
          mimeType: 'image/jpeg',
          size: 0,
        };
      }

      if (!item || !item.key) return null;
      const plain = typeof item.toObject === 'function' ? item.toObject() : { ...item };
      const url = await getInlineUrlFromR2(plain.key).catch(() => '');
      return {
        ...plain,
        url,
      };
    })
  ).then((items) => items.filter(Boolean));
};

/**
 * Resolve presigned URLs on both `attachments` and `hrReview.attachments` of a WorkReport document.
 */
const resolveWorkReportAttachments = async (reportDoc) => {
  if (!reportDoc) return reportDoc;
  const obj = typeof reportDoc.toObject === 'function' ? reportDoc.toObject() : { ...reportDoc };

  obj.attachments = await resolveAttachmentList(obj.attachments || []);

  if (obj.hrReview) {
    obj.hrReview = {
      ...obj.hrReview,
      attachments: await resolveAttachmentList(obj.hrReview.attachments || []),
    };
  }

  return obj;
};

/**
 * Extract all R2 object keys stored in a WorkReport (employee attachments + HR review attachments).
 */
const extractWorkReportR2Keys = (reportDoc) => {
  if (!reportDoc) return [];
  const keys = [];
  const pushKey = (item) => {
    if (typeof item === 'string' && item) keys.push(item);
    else if (item && item.key) keys.push(item.key);
  };
  (reportDoc.attachments || []).forEach(pushKey);
  if (reportDoc.hrReview && Array.isArray(reportDoc.hrReview.attachments)) {
    reportDoc.hrReview.attachments.forEach(pushKey);
  }
  return keys;
};

/**
 * Generate a short-lived presigned PUT URL for direct-to-R2 uploads (e.g., training videos).
 * @param {string} fileKey - R2 object key
 * @param {string} mimeType - Content-Type header expected on PUT
 * @param {number} expirySeconds - TTL in seconds (default 900 = 15 min)
 */
const getUploadUrlFromR2 = async (fileKey, mimeType, expirySeconds = 900) => {
  if (!s3Client) {
    throw new Error('R2 Client is not configured. Check env credentials.');
  }

  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileKey,
    ContentType: mimeType,
  });

  return await getSignedUrl(s3Client, command, { expiresIn: expirySeconds });
};

module.exports = {
  isR2Configured,
  uploadToR2,
  getUploadUrlFromR2,
  getPresignedUrlFromR2,
  getInlineUrlFromR2,
  deleteFromR2,
  resolveUserProfilePhoto,
  resolveAttendanceSelfies,
  resolveWorkReportAttachments,
  extractWorkReportR2Keys,
};
