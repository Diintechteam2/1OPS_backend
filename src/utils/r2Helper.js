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

module.exports = {
  isR2Configured,
  uploadToR2,
  getPresignedUrlFromR2,
  getInlineUrlFromR2,
  deleteFromR2,
  resolveUserProfilePhoto,
  resolveAttendanceSelfies,
};
