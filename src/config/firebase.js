const admin = require('firebase-admin');
const path = require('path');
const fs = require('fs');

let messaging = null;
let initError = null;

try {
  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  if (serviceAccountPath) {
    let serviceAccount = null;

    if (serviceAccountPath.trim().startsWith('{')) {
      serviceAccount = JSON.parse(serviceAccountPath);
    } else {
      // Resolve relative to working directory first, then fallback to backend root
      const cwdPath = path.resolve(process.cwd(), serviceAccountPath);
      const rootPath = path.resolve(__dirname, '../..', serviceAccountPath);
      const absolutePath = fs.existsSync(cwdPath) ? cwdPath : rootPath;

      if (fs.existsSync(absolutePath)) {
        serviceAccount = require(absolutePath);
      } else {
        initError = `Firebase service account file not found at: ${absolutePath}`;
        console.warn(initError);
      }
    }

    if (serviceAccount) {
      if (!admin.apps.length) {
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          projectId: projectId || serviceAccount.project_id,
        });
      }

      messaging = admin.messaging();
      console.log(`Firebase Admin SDK initialized successfully (project: ${projectId || serviceAccount.project_id}).`);
    }
  } else {
    initError = 'FIREBASE_SERVICE_ACCOUNT environment variable is missing.';
    console.warn(initError);
  }
} catch (error) {
  initError = `Failed to initialize Firebase Admin SDK: ${error.message}`;
  console.error(initError);
}

const getFirebaseInitError = () => initError;

module.exports = {
  admin,
  messaging,
  getFirebaseInitError,
};
