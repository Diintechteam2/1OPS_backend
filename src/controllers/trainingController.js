const crypto = require('crypto');
const mongoose = require('mongoose');
const TrainingVideo = require('../models/TrainingVideo');
const TrainingProgress = require('../models/TrainingProgress');
const User = require('../models/User');
const sendResponse = require('../utils/sendResponse');
const { normalizeDepartment } = require('../utils/departmentConfig');
const { sendNotification } = require('../utils/notificationHelper');
const {
  getUploadUrlFromR2,
  getInlineUrlFromR2,
  deleteFromR2,
  resolveUserProfilePhoto,
} = require('../utils/r2Helper');

const ALLOWED_VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const MAX_VIDEO_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB
const VIDEO_URL_TTL_SECONDS = 7200; // 2 hours
const UPLOAD_URL_TTL_SECONDS = 900; // 15 minutes

const sanitizeFileName = (rawName = 'video.mp4') => {
  const cleaned = String(rawName || 'video.mp4')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'video.mp4';
};

const normalizeTargetDepartments = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) return ['all'];
  const normalized = Array.from(
    new Set(
      raw
        .map((d) => String(d || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (normalized.length === 0 || normalized.includes('all')) return ['all'];
  return normalized;
};

const getActiveEmployeesForDepartments = async (clientId, targetDepartments) => {
  const employees = await User.find({
    clientId,
    role: 'employee',
    isActive: true,
  }).select('_id name employeeId department designation profileImageKey profileImageUrl');

  const targets = normalizeTargetDepartments(targetDepartments);
  if (targets.includes('all')) return employees;

  return employees.filter((emp) => targets.includes(normalizeDepartment(emp.department)));
};

const formatTrainingWithUrls = async (trainingDoc) => {
  const obj = typeof trainingDoc.toObject === 'function' ? trainingDoc.toObject() : { ...trainingDoc };
  const [videoUrl, thumbnailUrl] = await Promise.all([
    obj.videoKey ? getInlineUrlFromR2(obj.videoKey, VIDEO_URL_TTL_SECONDS).catch(() => '') : Promise.resolve(''),
    obj.thumbnailKey ? getInlineUrlFromR2(obj.thumbnailKey, VIDEO_URL_TTL_SECONDS).catch(() => '') : Promise.resolve(''),
  ]);
  return {
    ...obj,
    videoUrl,
    thumbnailUrl,
  };
};

const formatTrainingWithStats = async (trainingDoc, allActiveEmployees, progressByTrainingMap) => {
  const base = await formatTrainingWithUrls(trainingDoc);
  const targets = normalizeTargetDepartments(base.targetDepartments);
  const assignedEmployees = targets.includes('all')
    ? allActiveEmployees
    : allActiveEmployees.filter((emp) => targets.includes(normalizeDepartment(emp.department)));

  const assignedIdSet = new Set(assignedEmployees.map((e) => String(e._id)));
  const progressList = progressByTrainingMap.get(String(base._id)) || [];

  let completedCount = 0;
  let inProgressCount = 0;

  for (const p of progressList) {
    if (!assignedIdSet.has(String(p.userId))) continue;
    if (p.status === 'completed') completedCount += 1;
    else if (p.status === 'in_progress') inProgressCount += 1;
  }

  const totalAssignedCount = assignedEmployees.length;
  const completionRate =
    totalAssignedCount > 0 ? Math.round((completedCount / totalAssignedCount) * 100) : 0;

  return {
    ...base,
    totalAssignedCount,
    completedCount,
    inProgressCount,
    completionRate,
  };
};

const notifyAssignedEmployees = async ({ clientId, senderId, training, targetDepartments }) => {
  const recipients = await getActiveEmployeesForDepartments(clientId, targetDepartments);
  const recipientIds = recipients.map((e) => e._id);
  if (recipientIds.length === 0) return;

  await sendNotification({
    clientId,
    recipients: recipientIds,
    sender: senderId,
    title: 'New Training Video',
    message: `${training.title} has been assigned to your department.`,
    type: 'training',
    link: `/training/${training._id}`,
    extraData: {
      trainingId: String(training._id),
    },
  });
};

// === HR / ADMIN ENDPOINTS ===

// 1. Generate direct-to-R2 presigned PUT URL
exports.createUploadUrl = async (req, res, next) => {
  try {
    const { fileName, mimeType, sizeBytes } = req.body || {};

    if (!fileName || !mimeType) {
      return sendResponse(res, 400, false, 'fileName and mimeType are required.');
    }

    const cleanMime = String(mimeType).trim().toLowerCase();
    if (!ALLOWED_VIDEO_MIME_TYPES.has(cleanMime)) {
      return sendResponse(
        res,
        400,
        false,
        'Invalid video format. Only video/mp4, video/quicktime, and video/webm are allowed.'
      );
    }

    const numericSize = Number(sizeBytes);
    if (!Number.isFinite(numericSize) || numericSize <= 0) {
      return sendResponse(res, 400, false, 'Valid sizeBytes is required.');
    }
    if (numericSize > MAX_VIDEO_SIZE_BYTES) {
      return res.status(413).json({
        success: false,
        message: 'Video exceeds the maximum allowed size limit (100 MB).',
        error: 'PAYLOAD_TOO_LARGE',
      });
    }

    const folderId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(12).toString('hex');
    const safeName = sanitizeFileName(fileName);
    const videoKey = `training-videos/${req.clientId}/${folderId}/${Date.now()}-${safeName}`;

    const uploadUrl = await getUploadUrlFromR2(videoKey, cleanMime, UPLOAD_URL_TTL_SECONDS);

    return sendResponse(res, 200, true, 'Upload URL generated', {
      uploadUrl,
      videoKey,
    });
  } catch (error) {
    next(error);
  }
};

// 2. Create training video & notify target departments
exports.createTraining = async (req, res, next) => {
  try {
    const {
      title,
      description = '',
      videoKey,
      thumbnailKey = '',
      mimeType = 'video/mp4',
      fileSizeBytes = 0,
      durationSeconds = 0,
      targetDepartments,
      isActive = true,
    } = req.body || {};

    const cleanTitle = String(title || '').trim();
    const cleanKey = String(videoKey || '').trim();
    const expectedPrefix = `training-videos/${req.clientId}/`;

    if (!cleanTitle) {
      return sendResponse(res, 400, false, 'Training title is required.');
    }
    if (cleanTitle.length > 160) {
      return sendResponse(res, 400, false, 'Training title cannot exceed 160 characters.');
    }
    if (!cleanKey || !cleanKey.startsWith(expectedPrefix)) {
      return sendResponse(res, 400, false, 'Invalid or unauthorized videoKey for this company.');
    }

    const cleanMime = String(mimeType || 'video/mp4').trim().toLowerCase();
    if (!ALLOWED_VIDEO_MIME_TYPES.has(cleanMime)) {
      return sendResponse(
        res,
        400,
        false,
        'Invalid video format. Only video/mp4, video/quicktime, and video/webm are allowed.'
      );
    }

    const sizeNum = Number(fileSizeBytes) || 0;
    if (sizeNum > MAX_VIDEO_SIZE_BYTES) {
      return res.status(413).json({
        success: false,
        message: 'Video exceeds the maximum allowed size limit (100 MB).',
        error: 'PAYLOAD_TOO_LARGE',
      });
    }

    const normalizedTargets = normalizeTargetDepartments(targetDepartments);

    const training = await TrainingVideo.create({
      clientId: req.clientId,
      title: cleanTitle,
      description: String(description || '').trim().slice(0, 2000),
      videoKey: cleanKey,
      thumbnailKey: thumbnailKey && String(thumbnailKey).startsWith(expectedPrefix) ? String(thumbnailKey).trim() : '',
      mimeType: cleanMime,
      fileSizeBytes: Math.max(0, sizeNum),
      durationSeconds: Math.max(0, Number(durationSeconds) || 0),
      targetDepartments: normalizedTargets,
      isActive: Boolean(isActive),
      createdBy: req.user._id,
    });

    await training.populate('createdBy', 'name');

    if (training.isActive) {
      await notifyAssignedEmployees({
        clientId: req.clientId,
        senderId: req.user._id,
        training,
        targetDepartments: training.targetDepartments,
      });
    }

    const allActiveEmployees = await User.find({
      clientId: req.clientId,
      role: 'employee',
      isActive: true,
    }).select('_id department').lean();

    const data = await formatTrainingWithStats(training, allActiveEmployees, new Map());
    return sendResponse(res, 201, true, 'Training video published successfully', data);
  } catch (error) {
    next(error);
  }
};

// 3. List all trainings with completion summary (HR/Admin)
exports.getAllTrainings = async (req, res, next) => {
  try {
    const [trainings, allActiveEmployees, allProgress] = await Promise.all([
      TrainingVideo.find({ clientId: req.clientId })
        .populate('createdBy', 'name')
        .sort({ createdAt: -1 }),
      User.find({ clientId: req.clientId, role: 'employee', isActive: true })
        .select('_id department')
        .lean(),
      TrainingProgress.find({ clientId: req.clientId })
        .select('trainingId userId status')
        .lean(),
    ]);

    const progressByTraining = new Map();
    for (const p of allProgress) {
      const key = String(p.trainingId);
      if (!progressByTraining.has(key)) progressByTraining.set(key, []);
      progressByTraining.get(key).push(p);
    }

    const data = await Promise.all(
      trainings.map((t) => formatTrainingWithStats(t, allActiveEmployees, progressByTraining))
    );

    return sendResponse(res, 200, true, 'Trainings fetched', data);
  } catch (error) {
    next(error);
  }
};

// 4. Update training video (replace R2 video if videoKey changed; notify newly targeted departments)
exports.updateTraining = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid training ID format.');
    }

    const training = await TrainingVideo.findOne({ _id: id, clientId: req.clientId });
    if (!training) {
      return sendResponse(res, 404, false, 'Training video not found.');
    }

    const prevTargets = normalizeTargetDepartments(training.targetDepartments);
    const wasActive = Boolean(training.isActive);
    const prevVideoKey = training.videoKey;
    const expectedPrefix = `training-videos/${req.clientId}/`;

    const {
      title,
      description,
      targetDepartments,
      isActive,
      videoKey,
      mimeType,
      fileSizeBytes,
      durationSeconds,
    } = req.body || {};

    if (title !== undefined) {
      const cleanTitle = String(title).trim();
      if (!cleanTitle) return sendResponse(res, 400, false, 'Training title cannot be empty.');
      training.title = cleanTitle.slice(0, 160);
    }
    if (description !== undefined) {
      training.description = String(description).trim().slice(0, 2000);
    }
    if (targetDepartments !== undefined) {
      training.targetDepartments = normalizeTargetDepartments(targetDepartments);
    }
    if (isActive !== undefined) {
      training.isActive = Boolean(isActive);
    }
    if (videoKey !== undefined) {
      const cleanKey = String(videoKey).trim();
      if (!cleanKey.startsWith(expectedPrefix)) {
        return sendResponse(res, 400, false, 'Invalid or unauthorized videoKey for this company.');
      }
      training.videoKey = cleanKey;
    }
    if (mimeType !== undefined) {
      const cleanMime = String(mimeType).trim().toLowerCase();
      if (!ALLOWED_VIDEO_MIME_TYPES.has(cleanMime)) {
        return sendResponse(res, 400, false, 'Invalid video format.');
      }
      training.mimeType = cleanMime;
    }
    if (fileSizeBytes !== undefined) {
      const sizeNum = Number(fileSizeBytes) || 0;
      if (sizeNum > MAX_VIDEO_SIZE_BYTES) {
        return res.status(413).json({
          success: false,
          message: 'Video exceeds the maximum allowed size limit (100 MB).',
          error: 'PAYLOAD_TOO_LARGE',
        });
      }
      training.fileSizeBytes = Math.max(0, sizeNum);
    }
    if (durationSeconds !== undefined) {
      training.durationSeconds = Math.max(0, Number(durationSeconds) || 0);
    }

    await training.save();

    if (prevVideoKey && training.videoKey !== prevVideoKey) {
      await deleteFromR2(prevVideoKey).catch((err) => {
        console.warn('Failed to delete replaced training video from R2:', err.message);
      });
    }

    // Notify employees in newly targeted departments when active
    if (training.isActive) {
      const newTargets = normalizeTargetDepartments(training.targetDepartments);
      if (!wasActive) {
        await notifyAssignedEmployees({
          clientId: req.clientId,
          senderId: req.user._id,
          training,
          targetDepartments: newTargets,
        });
      } else if (!prevTargets.includes('all')) {
        if (newTargets.includes('all')) {
          const allEmps = await getActiveEmployeesForDepartments(req.clientId, ['all']);
          const newlyAdded = allEmps.filter((e) => !prevTargets.includes(normalizeDepartment(e.department)));
          if (newlyAdded.length > 0) {
            await sendNotification({
              clientId: req.clientId,
              recipients: newlyAdded.map((e) => e._id),
              sender: req.user._id,
              title: 'New Training Video',
              message: `${training.title} has been assigned to your department.`,
              type: 'training',
              link: `/training/${training._id}`,
              extraData: { trainingId: String(training._id) },
            });
          }
        } else {
          const addedDepts = newTargets.filter((d) => !prevTargets.includes(d));
          if (addedDepts.length > 0) {
            await notifyAssignedEmployees({
              clientId: req.clientId,
              senderId: req.user._id,
              training,
              targetDepartments: addedDepts,
            });
          }
        }
      }
    }

    await training.populate('createdBy', 'name');
    const [allActiveEmployees, progressList] = await Promise.all([
      User.find({ clientId: req.clientId, role: 'employee', isActive: true }).select('_id department').lean(),
      TrainingProgress.find({ clientId: req.clientId, trainingId: training._id }).select('trainingId userId status').lean(),
    ]);

    const progressMap = new Map([[String(training._id), progressList]]);
    const data = await formatTrainingWithStats(training, allActiveEmployees, progressMap);
    return sendResponse(res, 200, true, 'Training updated', data);
  } catch (error) {
    next(error);
  }
};

// 5. Delete training video (R2 video/thumbnail + progress records + TrainingVideo doc)
exports.deleteTraining = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid training ID format.');
    }

    const training = await TrainingVideo.findOne({ _id: id, clientId: req.clientId });
    if (!training) {
      return sendResponse(res, 404, false, 'Training video not found.');
    }

    const keysToDelete = [training.videoKey, training.thumbnailKey].filter(Boolean);
    if (keysToDelete.length > 0) {
      await Promise.allSettled(keysToDelete.map((key) => deleteFromR2(key)));
    }

    await Promise.all([
      TrainingProgress.deleteMany({ clientId: req.clientId, trainingId: training._id }),
      TrainingVideo.deleteOne({ _id: training._id, clientId: req.clientId }),
    ]);

    return sendResponse(res, 200, true, 'Training deleted successfully');
  } catch (error) {
    next(error);
  }
};

// 6. Per-employee completion tracking report (left-join active assigned employees against TrainingProgress)
exports.getTrainingProgressReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid training ID format.');
    }

    const training = await TrainingVideo.findOne({ _id: id, clientId: req.clientId }).populate('createdBy', 'name');
    if (!training) {
      return sendResponse(res, 404, false, 'Training video not found.');
    }

    const [assignedEmployees, progressDocs, formattedTraining] = await Promise.all([
      getActiveEmployeesForDepartments(req.clientId, training.targetDepartments),
      TrainingProgress.find({ clientId: req.clientId, trainingId: training._id }).lean(),
      formatTrainingWithUrls(training),
    ]);

    const progressByUser = new Map(progressDocs.map((p) => [String(p.userId), p]));

    const { department, status } = req.query;
    const deptFilter = department ? String(department).trim().toLowerCase() : '';
    const statusFilter = status ? String(status).trim().toLowerCase() : '';

    let completed = 0;
    let inProgress = 0;
    let notStarted = 0;

    const allRows = await Promise.all(
      assignedEmployees.map(async (emp) => {
        const p = progressByUser.get(String(emp._id));
        const resolvedEmp = await resolveUserProfilePhoto(emp);
        const empStatus = p?.status || 'not_started';

        if (empStatus === 'completed') completed += 1;
        else if (empStatus === 'in_progress') inProgress += 1;
        else notStarted += 1;

        return {
          userId: emp._id,
          name: emp.name,
          employeeId: emp.employeeId || '',
          department: emp.department || '',
          designation: emp.designation || '',
          profileImageUrl: resolvedEmp?.profileImageUrl || '',
          progress: p
            ? {
                status: p.status,
                watchedSeconds: p.watchedSeconds || 0,
                lastPositionSeconds: p.lastPositionSeconds || 0,
                durationSeconds: p.durationSeconds || training.durationSeconds || 0,
                progressPercent: p.progressPercent || 0,
                completedAt: p.completedAt || null,
                lastWatchedAt: p.lastWatchedAt || null,
              }
            : {
                status: 'not_started',
                watchedSeconds: 0,
                lastPositionSeconds: 0,
                durationSeconds: training.durationSeconds || 0,
                progressPercent: 0,
                completedAt: null,
                lastWatchedAt: null,
              },
        };
      })
    );

    const employees = allRows.filter((row) => {
      if (deptFilter && deptFilter !== 'all' && normalizeDepartment(row.department) !== deptFilter) {
        return false;
      }
      if (statusFilter && row.progress.status !== statusFilter) {
        return false;
      }
      return true;
    });

    return sendResponse(res, 200, true, 'Training progress fetched', {
      training: formattedTraining,
      summary: {
        totalAssigned: assignedEmployees.length,
        completed,
        inProgress,
        notStarted,
      },
      employees,
    });
  } catch (error) {
    next(error);
  }
};

// === EMPLOYEE ENDPOINTS ===

// 7. List my assigned active trainings
exports.getMyTrainings = async (req, res, next) => {
  try {
    const deptKey = normalizeDepartment(req.user?.department);
    const { status } = req.query;

    const trainings = await TrainingVideo.find({
      clientId: req.clientId,
      isActive: true,
      $or: [
        { targetDepartments: { $exists: false } },
        { targetDepartments: { $size: 0 } },
        { targetDepartments: { $in: ['all', deptKey] } },
      ],
    })
      .populate('createdBy', 'name')
      .sort({ createdAt: -1 });

    const trainingIds = trainings.map((t) => t._id);
    const progressDocs = await TrainingProgress.find({
      clientId: req.clientId,
      userId: req.user._id,
      trainingId: { $in: trainingIds },
    }).lean();

    const progressMap = new Map(progressDocs.map((p) => [String(p.trainingId), p]));

    const formatted = await Promise.all(
      trainings.map(async (t) => {
        const base = await formatTrainingWithUrls(t);
        const myProgress = progressMap.get(String(t._id)) || null;
        return {
          ...base,
          myProgress,
        };
      })
    );

    const filtered = formatted.filter((item) => {
      if (!status || status === 'all') return true;
      const pStatus = item.myProgress?.status || 'not_started';
      if (status === 'pending') return pStatus !== 'completed';
      return pStatus === status;
    });

    return sendResponse(res, 200, true, 'Trainings fetched', filtered);
  } catch (error) {
    next(error);
  }
};

// 8. Get single training detail (enforces tenant + department access; HR/Admin can view any)
exports.getTrainingById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid training ID format.');
    }

    const training = await TrainingVideo.findOne({ _id: id, clientId: req.clientId }).populate('createdBy', 'name');
    if (!training) {
      return sendResponse(res, 404, false, 'Training video not found.');
    }

    const isHrOrAdmin = req.user.role === 'hr' || req.user.role === 'admin';
    if (!isHrOrAdmin) {
      const deptKey = normalizeDepartment(req.user?.department);
      const targets = normalizeTargetDepartments(training.targetDepartments);
      if (!training.isActive || (!targets.includes('all') && !targets.includes(deptKey))) {
        return sendResponse(res, 403, false, 'Access denied. This training video is not assigned to your department.');
      }
    }

    const [base, myProgress] = await Promise.all([
      formatTrainingWithUrls(training),
      TrainingProgress.findOne({
        clientId: req.clientId,
        trainingId: training._id,
        userId: req.user._id,
      }).lean(),
    ]);

    return sendResponse(res, 200, true, 'Training fetched', {
      ...base,
      myProgress: myProgress || null,
    });
  } catch (error) {
    next(error);
  }
};

// 9. Update watch progress / auto-complete
exports.updateTrainingProgress = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid training ID format.');
    }

    const training = await TrainingVideo.findOne({ _id: id, clientId: req.clientId });
    if (!training) {
      return sendResponse(res, 404, false, 'Training video not found.');
    }

    const isHrOrAdmin = req.user.role === 'hr' || req.user.role === 'admin';
    if (!isHrOrAdmin) {
      const deptKey = normalizeDepartment(req.user?.department);
      const targets = normalizeTargetDepartments(training.targetDepartments);
      if (!training.isActive || (!targets.includes('all') && !targets.includes(deptKey))) {
        return sendResponse(res, 403, false, 'Access denied. This training video is not assigned to your department.');
      }
    }

    const existing = await TrainingProgress.findOne({
      clientId: req.clientId,
      trainingId: training._id,
      userId: req.user._id,
    });

    const incomingWatched = Math.max(0, Number(req.body?.watchedSeconds) || 0);
    const incomingLastPos = Math.max(0, Number(req.body?.lastPositionSeconds) || 0);
    const incomingDuration = Math.max(0, Number(req.body?.durationSeconds) || 0);
    const markCompleted = Boolean(req.body?.markCompleted);

    const effectiveDuration = incomingDuration || training.durationSeconds || existing?.durationSeconds || 1;
    const watchedSeconds = Math.max(existing?.watchedSeconds || 0, incomingWatched);

    const alreadyCompleted = existing?.status === 'completed';
    const computedPercent = Math.min(100, Math.round((watchedSeconds / effectiveDuration) * 100));
    const shouldComplete = alreadyCompleted || markCompleted || computedPercent >= 90;

    const status = shouldComplete
      ? 'completed'
      : watchedSeconds > 0 || incomingLastPos > 0
      ? 'in_progress'
      : 'not_started';

    const progressPercent = shouldComplete ? 100 : computedPercent;
    const completedAt = shouldComplete ? existing?.completedAt || new Date() : null;
    const lastWatchedAt = new Date();

    const updated = await TrainingProgress.findOneAndUpdate(
      {
        clientId: req.clientId,
        trainingId: training._id,
        userId: req.user._id,
      },
      {
        $set: {
          status,
          watchedSeconds,
          lastPositionSeconds: incomingLastPos,
          durationSeconds: effectiveDuration,
          progressPercent,
          completedAt,
          lastWatchedAt,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    return sendResponse(res, 200, true, 'Progress updated', {
      status: updated.status,
      watchedSeconds: updated.watchedSeconds,
      lastPositionSeconds: updated.lastPositionSeconds,
      durationSeconds: updated.durationSeconds,
      progressPercent: updated.progressPercent,
      completedAt: updated.completedAt,
      lastWatchedAt: updated.lastWatchedAt,
    });
  } catch (error) {
    next(error);
  }
};
