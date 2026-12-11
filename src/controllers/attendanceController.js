const Attendance = require('../models/Attendance');
const Leave = require('../models/Leave');
const WFHRequest = require('../models/WFHRequest');
const Client = require('../models/Client');
const { getTodayString } = require('../utils/dateHelpers');
const sendResponse = require('../utils/sendResponse');
const { uploadToR2, resolveAttendanceSelfies } = require('../utils/r2Helper');
const https = require('https');

// Helper to reverse geocode Lat/Lng to Address Name using Google Maps Geocoding API
const reverseGeocode = (lat, lng) => {
  return new Promise((resolve) => {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
      console.warn('Google Maps API key is missing in reverseGeocode helper. Using fallback.');
      resolve(`${lat}, ${lng}`);
      return;
    }
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${apiKey}`;
    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.status === 'OK' && parsed.results && parsed.results.length > 0) {
            resolve(parsed.results[0].formatted_address);
          } else {
            resolve(`${lat}, ${lng}`);
          }
        } catch (e) {
          resolve(`${lat}, ${lng}`);
        }
      });
    }).on('error', (err) => {
      resolve(`${lat}, ${lng}`);
    });
  });
};

// Helper to calculate Haversine distance in meters
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // Earth radius in meters
  const φ1 = lat1 * Math.PI/180;
  const φ2 = lat2 * Math.PI/180;
  const Δφ = (lat2-lat1) * Math.PI/180;
  const Δλ = (lon2-lon1) * Math.PI/180;

  const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
            Math.cos(φ1) * Math.cos(φ2) *
            Math.sin(Δλ/2) * Math.sin(Δλ/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

  return R * c;
}

// Check in with GPS
exports.markIn = async (req, res, next) => {
  try {
    const { checkInLat, checkInLng, type = 'office' } = req.body;
    if (!req.file) {
      return sendResponse(res, 400, false, 'A live selfie photo is required for check-in.');
    }
    const todayStr = getTodayString();
    
    // Check if attendance already marked
    let attendance = await Attendance.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });
    if (attendance) {
      return sendResponse(res, 400, false, 'Already clocked in for today.');
    }

    // Check if user is on approved leave today
    const now = new Date();
    const approvedLeave = await Leave.findOne({
      userId: req.user._id,
      clientId: req.clientId,
      status: 'approved',
      fromDate: { $lte: now },
      toDate: { $gte: now }
    });

    if (approvedLeave) {
      return sendResponse(res, 400, false, `Cannot check in. You have an approved leave (${approvedLeave.leaveType}) for today.`);
    }

    // Check if user has an approved WFH request today
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const approvedWfh = await WFHRequest.findOne({
      userId: req.user._id,
      clientId: req.clientId,
      status: 'approved',
      date: { $gte: startOfDay, $lte: endOfDay }
    });

    // Resolve attendance type and status
    let resolvedType = type;
    if (req.user && req.user.workMode === 'remote') {
      resolvedType = 'remote';
    }
    let resolvedStatus = 'present';

    if (approvedWfh) {
      resolvedType = 'remote';
      resolvedStatus = 'wfh';
    } else {
      if (resolvedType === 'remote') {
        resolvedStatus = 'wfh';
      }
    }

    // Geofencing verification (Only if work type is 'office')
    if (resolvedType === 'office') {
      const client = await Client.findById(req.clientId);
      if (client && client.officeLat !== null && client.officeLng !== null) {
        if (checkInLat === undefined || checkInLng === undefined || checkInLat === null || checkInLng === null) {
          return sendResponse(res, 400, false, 'GPS coordinates (latitude and longitude) are required for office clock-in.');
        }
        const dist = calculateDistance(
          parseFloat(checkInLat),
          parseFloat(checkInLng),
          client.officeLat,
          client.officeLng
        );
        if (dist > 300) {
          return sendResponse(res, 400, false, `Clock-in denied. You are outside the 300-meter office boundary (Current distance: ${Math.round(dist)}m).`);
        }
      }
    }

    // Run reverse geocoding and selfie upload to R2 in parallel
    const ext = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const selfieKey = `attendance/${req.clientId}/${req.user._id}/${todayStr}-in-${Date.now()}.${ext}`;

    const [locationName] = await Promise.all([
      checkInLat && checkInLng
        ? reverseGeocode(parseFloat(checkInLat), parseFloat(checkInLng))
        : Promise.resolve(''),
      uploadToR2(req.file.buffer, selfieKey, req.file.mimetype),
    ]);

    attendance = await Attendance.create({
      userId: req.user._id,
      clientId: req.clientId,
      date: todayStr,
      checkInTime: now,
      checkInLat,
      checkInLng,
      checkInLocationName: locationName,
      checkInSelfie: selfieKey,
      type: resolvedType,
      status: resolvedStatus,
      isMarked: true
    });

    const resolvedAttendance = await resolveAttendanceSelfies(attendance);
    return sendResponse(res, 201, true, 'Log-in recorded successfully', resolvedAttendance);
  } catch (error) {
    next(error);
  }
};

// Check out with GPS
exports.markOut = async (req, res, next) => {
  try {
    const { checkOutLat, checkOutLng } = req.body;
    if (!req.file) {
      return sendResponse(res, 400, false, 'A live selfie photo is required for check-out.');
    }
    const todayStr = getTodayString();

    const attendance = await Attendance.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });
    if (!attendance || !attendance.checkInTime) {
      return sendResponse(res, 400, false, 'No check-in record found for today.');
    }

    if (attendance.checkOutTime) {
      return sendResponse(res, 400, false, 'Already clocked out for today.');
    }

    const now = new Date();
    attendance.checkOutTime = now;
    attendance.checkOutLat = checkOutLat;
    attendance.checkOutLng = checkOutLng;

    // Calculate total hours
    const checkIn = new Date(attendance.checkInTime);
    const hours = (now - checkIn) / (1000 * 60 * 60);
    attendance.totalHours = parseFloat(hours.toFixed(2));

    // Update status based on working hours if not a leave or wfh
    if (attendance.status !== 'leave' && attendance.status !== 'wfh') {
      if (attendance.totalHours < 4) {
        attendance.status = 'half-day';
      } else if (attendance.totalHours < 9) {
        attendance.status = 'late';
      } else {
        attendance.status = 'present';
      }
    }

    const ext = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const selfieKey = `attendance/${req.clientId}/${req.user._id}/${todayStr}-out-${Date.now()}.${ext}`;

    // Run reverse geocoding and selfie upload to R2 in parallel
    const [outLocationName] = await Promise.all([
      checkOutLat && checkOutLng
        ? reverseGeocode(parseFloat(checkOutLat), parseFloat(checkOutLng))
        : Promise.resolve(''),
      uploadToR2(req.file.buffer, selfieKey, req.file.mimetype),
    ]);

    attendance.checkOutLocationName = outLocationName;
    attendance.checkOutSelfie = selfieKey;
    await attendance.save();
    const resolvedAttendance = await resolveAttendanceSelfies(attendance);
    return sendResponse(res, 200, true, 'Log-out recorded successfully', resolvedAttendance);
  } catch (error) {
    next(error);
  }
};

// Get today's attendance record
exports.getTodayAttendance = async (req, res, next) => {
  try {
    const todayStr = getTodayString();
    const attendance = await Attendance.findOne({ userId: req.user._id, clientId: req.clientId, date: todayStr });
    const resolvedAttendance = await resolveAttendanceSelfies(attendance);
    return sendResponse(res, 200, true, 'Today attendance record fetched', resolvedAttendance);
  } catch (error) {
    next(error);
  }
};

// Get history (filtered by month and year)
exports.getHistory = async (req, res, next) => {
  try {
    const { month, year } = req.query;
    if (!month || !year) {
      return sendResponse(res, 400, false, 'Month and year parameters are required.');
    }

    const formattedMonth = String(month).padStart(2, '0');
    const prefix = `${year}-${formattedMonth}-`;

    // Retrieve attendance records for the month using regex or string starting
    const history = await Attendance.find({
      userId: req.user._id,
      clientId: req.clientId,
      date: { $regex: new RegExp(`^${prefix}`) }
    }).sort({ date: -1 });

    const resolvedHistory = await Promise.all(history.map(resolveAttendanceSelfies));
    return sendResponse(res, 200, true, 'Attendance history fetched', resolvedHistory);
  } catch (error) {
    next(error);
  }
};

// Get summary stats (present/absent/leave/wfh counts)
exports.getStats = async (req, res, next) => {
  try {
    const userId = req.user._id;
    
    const stats = await Attendance.aggregate([
      { $match: { userId, clientId: req.clientId } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);

    // Map aggregate result to structured object
    const result = {
      present: 0,
      absent: 0,
      late: 0,
      halfDay: 0,
      leave: 0,
      wfh: 0
    };

    stats.forEach(item => {
      if (item._id === 'present') result.present = item.count;
      if (item._id === 'absent') result.absent = item.count;
      if (item._id === 'late') result.late = item.count;
      if (item._id === 'half-day') result.halfDay = item.count;
      if (item._id === 'leave') result.leave = item.count;
      if (item._id === 'wfh') result.wfh = item.count;
    });

    return sendResponse(res, 200, true, 'Summary stats fetched', result);
  } catch (error) {
    next(error);
  }
};
