const multer = require('multer');

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

const createImageUpload = (maxSizeBytes) => {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxSizeBytes,
    },
    fileFilter: (req, file, cb) => {
      if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error('Only JPEG, PNG, and WebP images are allowed.'), false);
      }
    },
  });
};

// Attendance selfie: compressed on client to <= 200 KB (allow slight overhead up to 250 KB)
const selfieUpload = createImageUpload(250 * 1024);

// Profile photo: compressed on client to <= 400 KB (allow slight overhead up to 500 KB)
const profilePhotoUpload = createImageUpload(500 * 1024);

module.exports = {
  selfieUpload,
  profilePhotoUpload,
};

