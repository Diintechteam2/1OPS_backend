const WorkReport = require('../models/WorkReport');
const { getTodayString } = require('../utils/dateHelpers');
const sendResponse = require('../utils/sendResponse');
const { normalizeDepartment } = require('../utils/departmentConfig');
const { detectImageMimeType } = require('../middleware/imageUpload');
const {
  uploadToR2,
  deleteFromR2,
  resolveWorkReportAttachments,
} = require('../utils/r2Helper');

const parseJsonArrayOrObject = (value, fallback, fieldName) => {
  if (value === undefined || value === null || value === '') return { value: fallback };
  if (typeof value !== 'string') return { value };
  try {
    return { value: JSON.parse(value) };
  } catch (_) {
    return { error: `Invalid JSON format for '${fieldName}'.` };
  }
};

const getAttachmentKey = (item) => {
  if (!item) return '';
  if (typeof item === 'string') return item;
  return item.key || '';
};

const validateAndUploadReportImages = async (files = [], clientId, userId, dateStr) => {
  if (!Array.isArray(files) || files.length === 0) return { uploaded: [] };

  const validated = [];
  for (const file of files) {
    const detectedMime = detectImageMimeType(file.buffer);
    if (!detectedMime) {
      return { error: `Invalid image file '${file.originalname || 'attachment'}'. Only genuine JPEG, PNG, and WebP images are allowed.` };
    }
    const ext = detectedMime === 'image/png' ? 'png' : detectedMime === 'image/webp' ? 'webp' : 'jpg';
    const rand = Math.random().toString(36).slice(2, 8);
    const key = `work-reports/${clientId}/${userId}/${dateStr}/${Date.now()}-${rand}.${ext}`;
    validated.push({ file, detectedMime, key });
  }

  const uploaded = [];
  for (const item of validated) {
    await uploadToR2(item.file.buffer, item.key, item.detectedMime);
    uploaded.push({
      key: item.key,
      fileName: item.file.originalname || item.key.split('/').pop(),
      mimeType: item.detectedMime,
      size: item.file.size || item.file.buffer.length,
      uploadedAt: new Date(),
    });
  }

  return { uploaded };
};

// Shared helper to validate and normalize role/department-specific work report payloads
const prepareReportPayload = (body, user, dateStr) => {
  const {
    title = '',
    details = '',
    priority = 2,
    departmentType,
  } = body;

  const parsedTags = parseJsonArrayOrObject(body.tags, [], 'tags');
  if (parsedTags.error) return { error: parsedTags.error };

  const parsedMetrics = parseJsonArrayOrObject(body.metrics, {}, 'metrics');
  if (parsedMetrics.error) return { error: parsedMetrics.error };

  const tags = Array.isArray(parsedTags.value) ? parsedTags.value : [];
  const metrics = parsedMetrics.value && typeof parsedMetrics.value === 'object' ? parsedMetrics.value : {};

  const effectiveDept = departmentType || normalizeDepartment(user?.department);
  const cleanTitle = String(title || '').trim();
  const cleanDetails = String(details || '').trim();

  if (effectiveDept === 'sales') {
    const callsCount = Number(metrics.callsCount) || 0;
    const answeredCount = Number(metrics.answeredCount) || 0;
    const noResponseCount = Number(metrics.noResponseCount) || 0;
    const notConnectedCount = Number(metrics.notConnectedCount) || 0;
    const interestedCount = Number(metrics.interestedCount) || 0;
    const leadsCount = metrics.leadsCount !== undefined ? Number(metrics.leadsCount) || 0 : interestedCount;

    if (callsCount < 0 || answeredCount < 0 || noResponseCount < 0 || notConnectedCount < 0 || interestedCount < 0) {
      return { error: 'Call and interested counts cannot be negative.' };
    }

    return {
      data: {
        title: cleanTitle || `Sales Call Report — ${dateStr}`,
        details:
          cleanDetails ||
          `Total Calls: ${callsCount} | Answered: ${answeredCount} | No Response: ${noResponseCount} | Not Connected: ${notConnectedCount} | Interested: ${interestedCount}`,
        tags,
        priority: Number(priority) || 2,
        departmentType: 'sales',
        metrics: {
          callsCount,
          answeredCount,
          noResponseCount,
          notConnectedCount,
          leadsCount,
          interestedCount,
        },
      },
    };
  }

  if (effectiveDept === 'video_editing') {
    const videosCount = Number(metrics.videosCount) || 0;
    const clientName = String(metrics.clientName || '').trim();
    const deliverableLink = String(metrics.deliverableLink || '').trim();
    const videoStatus = String(metrics.videoStatus || 'final').trim();

    if (videosCount < 0) {
      return { error: 'Videos count cannot be negative.' };
    }

    return {
      data: {
        title:
          cleanTitle ||
          `Video Editing Report${clientName ? ` — ${clientName}` : ''} (${videosCount} ${videosCount === 1 ? 'Video' : 'Videos'})`,
        details:
          cleanDetails ||
          `Videos Edited: ${videosCount}${clientName ? ` | Client: ${clientName}` : ''} | Status: ${videoStatus}${deliverableLink ? ` | Link: ${deliverableLink}` : ''}`,
        tags,
        priority: Number(priority) || 2,
        departmentType: 'video_editing',
        metrics: {
          videosCount,
          clientName,
          deliverableLink,
          videoStatus,
        },
      },
    };
  }

  // Standard / Tech / Operations report requires title & details
  if (!cleanTitle || !cleanDetails) {
    return { error: 'Title and details are required.' };
  }

  return {
    data: {
      title: cleanTitle,
      details: cleanDetails,
      tags,
      priority: Number(priority) || 2,
      departmentType: effectiveDept,
      metrics,
    },
  };
};

// Submit daily work report (supports JSON and multipart/form-data with up to 5 images)
exports.submitReport = async (req, res, next) => {
  try {
    const todayStr = getTodayString();
    const { data, error } = prepareReportPayload(req.body, req.user, todayStr);
    if (error) {
      return sendResponse(res, 400, false, error);
    }

    const existingReport = await WorkReport.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });
    if (existingReport) {
      return res.status(409).json({
        success: false,
        message: 'Already submitted today. You can only submit one report per day.',
        error: 'CONFLICT',
      });
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length > 5) {
      return sendResponse(res, 400, false, 'Maximum 5 images are allowed per work report.');
    }

    let attachments = [];
    if (files.length > 0) {
      const uploadRes = await validateAndUploadReportImages(files, req.clientId, req.user._id, todayStr);
      if (uploadRes.error) {
        return sendResponse(res, 400, false, uploadRes.error);
      }
      attachments = uploadRes.uploaded;
    } else if (Array.isArray(req.body.attachments)) {
      attachments = req.body.attachments;
    }

    const report = await WorkReport.create({
      userId: req.user._id,
      clientId: req.clientId,
      date: todayStr,
      ...data,
      attachments,
    });

    const resolved = await resolveWorkReportAttachments(report);
    return sendResponse(res, 201, true, 'Work report submitted successfully', resolved);
  } catch (error) {
    next(error);
  }
};

// Get own past reports (paginated)
exports.getMyReports = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const skip = (page - 1) * limit;

    const total = await WorkReport.countDocuments({ userId: req.user._id, clientId: req.clientId });
    const reports = await WorkReport.find({ userId: req.user._id, clientId: req.clientId })
      .populate('hrReview.reviewedBy', 'name role designation')
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit);

    const resolvedReports = await Promise.all(reports.map(resolveWorkReportAttachments));

    return sendResponse(res, 200, true, 'Work reports history fetched', {
      reports: resolvedReports,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Check if today's report is submitted
exports.checkTodayReportStatus = async (req, res, next) => {
  try {
    const todayStr = getTodayString();
    const report = await WorkReport.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr })
      .populate('hrReview.reviewedBy', 'name role designation');

    const resolvedReport = report ? await resolveWorkReportAttachments(report) : null;

    return sendResponse(res, 200, true, 'Today report status checked', {
      submitted: !!resolvedReport,
      report: resolvedReport,
    });
  } catch (error) {
    next(error);
  }
};

// Get a single report details by ID (owner OR HR/Admin within same client)
exports.getReportById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const report = await WorkReport.findOne({ _id: id, clientId: req.clientId })
      .populate('userId', 'name email employeeId department designation')
      .populate('hrReview.reviewedBy', 'name role designation');

    if (!report) {
      return sendResponse(res, 404, false, 'Work report not found.');
    }

    const ownerId = report.userId?._id ? String(report.userId._id) : String(report.userId);
    const isOwner = ownerId === String(req.user._id);
    const isHrOrAdmin = req.user.role === 'hr' || req.user.role === 'admin';

    if (!isOwner && !isHrOrAdmin) {
      return sendResponse(res, 403, false, 'Access denied. You cannot view this work report.');
    }

    const resolved = await resolveWorkReportAttachments(report);
    return sendResponse(res, 200, true, 'Work report fetched successfully', resolved);
  } catch (error) {
    next(error);
  }
};

// Update a work report (owner only; supports retainedAttachments + new multipart image uploads)
exports.updateReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const report = await WorkReport.findOne({ _id: id, clientId: req.clientId });
    if (!report) {
      return sendResponse(res, 404, false, 'Work report not found.');
    }

    if (String(report.userId) !== String(req.user._id)) {
      return sendResponse(res, 403, false, 'Access denied. Only the report owner can update it.');
    }

    const { data, error } = prepareReportPayload(req.body, req.user, report.date);
    if (error) {
      return sendResponse(res, 400, false, error);
    }

    const existingAttachments = Array.isArray(report.attachments) ? report.attachments : [];
    const files = Array.isArray(req.files) ? req.files : [];

    let keptAttachments = existingAttachments;
    let droppedKeys = [];

    if (req.body.retainedAttachments !== undefined) {
      const parsedRetained = parseJsonArrayOrObject(req.body.retainedAttachments, [], 'retainedAttachments');
      if (parsedRetained.error || !Array.isArray(parsedRetained.value)) {
        return sendResponse(res, 400, false, parsedRetained.error || "'retainedAttachments' must be an array of keys.");
      }

      const retainedSet = new Set(parsedRetained.value.map(String));
      keptAttachments = [];
      existingAttachments.forEach((att) => {
        const key = getAttachmentKey(att);
        if (key && retainedSet.has(key)) {
          keptAttachments.push(att);
        } else if (key) {
          droppedKeys.push(key);
        }
      });
    }

    if (keptAttachments.length + files.length > 5) {
      return sendResponse(res, 400, false, 'Maximum 5 images are allowed per work report.');
    }

    let newlyUploaded = [];
    if (files.length > 0) {
      const uploadRes = await validateAndUploadReportImages(files, req.clientId, req.user._id, report.date);
      if (uploadRes.error) {
        return sendResponse(res, 400, false, uploadRes.error);
      }
      newlyUploaded = uploadRes.uploaded;
    }

    if (droppedKeys.length > 0) {
      await Promise.allSettled(droppedKeys.map((key) => deleteFromR2(key)));
    }

    report.title = data.title;
    report.details = data.details;
    report.tags = data.tags;
    report.priority = data.priority;
    report.departmentType = data.departmentType;
    report.metrics = data.metrics;
    report.attachments = [...keptAttachments, ...newlyUploaded];

    await report.save();
    await report.populate('hrReview.reviewedBy', 'name role designation');

    const resolved = await resolveWorkReportAttachments(report);
    return sendResponse(res, 200, true, 'Work report updated successfully', resolved);
  } catch (error) {
    next(error);
  }
};
