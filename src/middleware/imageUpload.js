const multer = require('multer');

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

/**
 * Inspect file buffer magic bytes to verify genuine JPEG, PNG, or WebP images.
 * Prevents spoofed MIME headers or renamed non-image files.
 */
const detectImageMimeType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
};

const createImageUpload = (maxSizeBytes, maxFiles = 1) => {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxSizeBytes,
      files: maxFiles,
    },
    fileFilter: (req, file, cb) => {
      if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
        cb(null, true);
      } else {
        const err = new Error('Only JPEG, PNG, and WebP images are allowed.');
        err.statusCode = 400;
        err.error = 'BAD_REQUEST';
        cb(err, false);
      }
    },
  });
};

// Attendance selfie: compressed on client to <= 200 KB (allow slight overhead up to 250 KB)
const selfieUpload = createImageUpload(250 * 1024, 1);

// Profile photo: compressed on client to <= 400 KB (allow slight overhead up to 500 KB)
const profilePhotoUpload = createImageUpload(500 * 1024, 1);

// Work report & HR review images: max 5 images per request, max 2 MB each
const workReportImageUpload = createImageUpload(2 * 1024 * 1024, 5);

module.exports = {
  selfieUpload,
  profilePhotoUpload,
  workReportImageUpload,
  detectImageMimeType,
};
