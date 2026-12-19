const WorkReport = require('../models/WorkReport');
const { getTodayString } = require('../utils/dateHelpers');
const sendResponse = require('../utils/sendResponse');
const { normalizeDepartment } = require('../utils/departmentConfig');

// Shared helper to validate and normalize role/department-specific work report payloads
const prepareReportPayload = (body, user, dateStr) => {
  const {
    title = '',
    details = '',
    tags = [],
    priority = 2,
    attachments = [],
    departmentType,
    metrics = {},
  } = body;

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
        tags: Array.isArray(tags) ? tags : [],
        priority: Number(priority) || 2,
        attachments: Array.isArray(attachments) ? attachments : [],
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
        tags: Array.isArray(tags) ? tags : [],
        priority: Number(priority) || 2,
        attachments: Array.isArray(attachments) ? attachments : [],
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
      tags: Array.isArray(tags) ? tags : [],
      priority: Number(priority) || 2,
      attachments: Array.isArray(attachments) ? attachments : [],
      departmentType: effectiveDept,
      metrics,
    },
  };
};

// Submit daily work report
exports.submitReport = async (req, res, next) => {
  try {
    const todayStr = getTodayString();
    const { data, error } = prepareReportPayload(req.body, req.user, todayStr);
    if (error) {
      return sendResponse(res, 400, false, error);
    }

    // Check if report already exists for today
    const existingReport = await WorkReport.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });
    if (existingReport) {
      return res.status(409).json({
        success: false,
        message: 'Already submitted today. You can only submit one report per day.',
        error: 'CONFLICT',
      });
    }

    const report = await WorkReport.create({
      userId: req.user._id,
      clientId: req.clientId,
      date: todayStr,
      ...data,
    });

    return sendResponse(res, 201, true, 'Work report submitted successfully', report);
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
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit);

    return sendResponse(res, 200, true, 'Work reports history fetched', {
      reports,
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
    const report = await WorkReport.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });

    return sendResponse(res, 200, true, 'Today report status checked', {
      submitted: !!report,
      report: report || null,
    });
  } catch (error) {
    next(error);
  }
};

// Get a single report details by ID
exports.getReportById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const report = await WorkReport.findOne({ _id: id, userId: req.user._id, clientId: req.clientId });
    if (!report) {
      return sendResponse(res, 404, false, 'Work report not found or unauthorized.');
    }
    return sendResponse(res, 200, true, 'Work report fetched successfully', report);
  } catch (error) {
    next(error);
  }
};

// Update a work report
exports.updateReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const report = await WorkReport.findOne({ _id: id, userId: req.user._id, clientId: req.clientId });
    if (!report) {
      return sendResponse(res, 404, false, 'Work report not found or unauthorized.');
    }

    const { data, error } = prepareReportPayload(req.body, req.user, report.date);
    if (error) {
      return sendResponse(res, 400, false, error);
    }

    report.title = data.title;
    report.details = data.details;
    report.tags = data.tags;
    report.priority = data.priority;
    report.attachments = data.attachments;
    report.departmentType = data.departmentType;
    report.metrics = data.metrics;

    await report.save();

    return sendResponse(res, 200, true, 'Work report updated successfully', report);
  } catch (error) {
    next(error);
  }
};
