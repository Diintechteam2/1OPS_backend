const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Leave = require('../models/Leave');
const WFHRequest = require('../models/WFHRequest');
const CorrectionRequest = require('../models/CorrectionRequest');
const Feedback = require('../models/Feedback');
const WorkReport = require('../models/WorkReport');
const Policy = require('../models/Policy');
const Notification = require('../models/Notification');
const { getTodayString } = require('../utils/dateHelpers');
const sendResponse = require('../utils/sendResponse');
const bcrypt = require('bcryptjs');
const { sendNotification } = require('../utils/notificationHelper');
const { normalizeDepartment } = require('../utils/departmentConfig');
const { detectImageMimeType } = require('../middleware/imageUpload');
const {
  uploadToR2,
  deleteFromR2,
  resolveUserProfilePhoto,
  resolveAttendanceSelfies,
  resolveWorkReportAttachments,
  extractWorkReportR2Keys,
} = require('../utils/r2Helper');

// === EMPLOYEE MANAGEMENT ===

exports.getEmployees = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const skip = (page - 1) * limit;
    const { search, department, status } = req.query;

    // Always filter by clientId for data isolation
    const query = { clientId: req.clientId };
    if (department) {
      query.department = department;
    }
    if (status === 'active') {
      query.isActive = true;
    } else if (status === 'inactive') {
      query.isActive = false;
    }

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { employeeId: { $regex: search, $options: 'i' } }
      ];
    }

    const total = await User.countDocuments(query);
    const employees = await User.find(query)
      .sort({ employeeId: 1 })
      .skip(skip)
      .limit(limit);

    const resolvedEmployees = await Promise.all(employees.map(resolveUserProfilePhoto));

    return sendResponse(res, 200, true, 'Employees fetched successfully', {
      employees: resolvedEmployees,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    next(error);
  }
};

exports.getEmployeeById = async (req, res, next) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }
    const resolvedEmployee = await resolveUserProfilePhoto(employee);
    return sendResponse(res, 200, true, 'Employee details fetched', resolvedEmployee);
  } catch (error) {
    next(error);
  }
};

exports.updateEmployee = async (req, res, next) => {
  try {
    const {
      name, role, department, designation, phone, joiningDate, isActive,
      aadhaar, pan, temporaryAddress, permanentAddress, localGuardianPhone,
      reportingManagerName, reportingManagerEmail, reportingManagerPhone,
      password, workMode, weekends, customModules
    } = req.body;
    
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    // Role Hierarchy Validation: HR cannot update an Admin's or another HR's details
    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr') && req.user._id.toString() !== employee._id.toString()) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot update Admin or other HR details.');
    }

    // Role Hierarchy Validation: HR cannot promote users to Admin
    if (role === 'admin' && req.user.role === 'hr') {
      return sendResponse(res, 403, false, 'Access denied. HR cannot promote users to Admin.');
    }

    if (name !== undefined) employee.name = name;
    if (role !== undefined) employee.role = role;
    if (department !== undefined) employee.department = department;
    if (designation !== undefined) employee.designation = designation;
    if (phone !== undefined) employee.phone = phone;
    if (joiningDate !== undefined) employee.joiningDate = new Date(joiningDate);
    if (isActive !== undefined) employee.isActive = isActive;

    if (aadhaar !== undefined) employee.aadhaar = aadhaar;
    if (pan !== undefined) employee.pan = pan;
    if (temporaryAddress !== undefined) employee.temporaryAddress = temporaryAddress;
    if (permanentAddress !== undefined) employee.permanentAddress = permanentAddress;
    if (localGuardianPhone !== undefined) employee.localGuardianPhone = localGuardianPhone;
    if (reportingManagerName !== undefined) employee.reportingManagerName = reportingManagerName;
    if (reportingManagerEmail !== undefined) employee.reportingManagerEmail = reportingManagerEmail;
    if (reportingManagerPhone !== undefined) employee.reportingManagerPhone = reportingManagerPhone;
    if (workMode !== undefined) employee.workMode = workMode;
    if (weekends !== undefined) employee.weekends = weekends;
    if (customModules !== undefined) employee.customModules = Array.isArray(customModules) ? customModules : [];

    if (password !== undefined && password.trim() !== '') {
      const salt = await bcrypt.genSalt(10);
      employee.password = await bcrypt.hash(password, salt);
    }

    await employee.save();
    return sendResponse(res, 200, true, 'Employee updated successfully', employee);
  } catch (error) {
    next(error);
  }
};

exports.deactivateEmployee = async (req, res, next) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    // Role Hierarchy Validation: HR cannot deactivate an Admin or HR
    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr')) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot deactivate an Admin or HR.');
    }

    employee.isActive = false;
    await employee.save();
    
    return sendResponse(res, 200, true, 'Employee deactivated successfully', employee);
  } catch (error) {
    next(error);
  }
};

exports.activateEmployee = async (req, res, next) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr')) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot activate an Admin or HR.');
    }

    employee.isActive = true;
    await employee.save();

    return sendResponse(res, 200, true, 'Employee activated successfully', employee);
  } catch (error) {
    next(error);
  }
};

exports.deleteEmployeePermanently = async (req, res, next) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    if (employee._id.toString() === req.user._id.toString()) {
      return sendResponse(res, 400, false, 'You cannot delete your own account.');
    }

    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr')) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot delete an Admin or HR.');
    }

    // Collect all R2 keys (profile photo + all attendance check-in/out selfies)
    const [attendanceRecords, workReportRecords] = await Promise.all([
      Attendance.find(
        { userId: employee._id, clientId: req.clientId },
        'checkInSelfie checkOutSelfie'
      ).lean(),
      WorkReport.find(
        { userId: employee._id, clientId: req.clientId },
        'attachments hrReview'
      ).lean(),
    ]);

    const r2Keys = [];
    if (employee.profileImageKey) r2Keys.push(employee.profileImageKey);
    attendanceRecords.forEach((rec) => {
      if (rec.checkInSelfie) r2Keys.push(rec.checkInSelfie);
      if (rec.checkOutSelfie) r2Keys.push(rec.checkOutSelfie);
    });
    workReportRecords.forEach((rep) => {
      r2Keys.push(...extractWorkReportR2Keys(rep));
    });

    if (r2Keys.length > 0) {
      await Promise.allSettled(r2Keys.map((key) => deleteFromR2(key)));
    }

    // Delete all employee-owned records from MongoDB
    await Promise.all([
      Attendance.deleteMany({ userId: employee._id, clientId: req.clientId }),
      Leave.deleteMany({ userId: employee._id, clientId: req.clientId }),
      WFHRequest.deleteMany({ userId: employee._id, clientId: req.clientId }),
      CorrectionRequest.deleteMany({ userId: employee._id, clientId: req.clientId }),
      Feedback.deleteMany({ userId: employee._id, clientId: req.clientId }),
      WorkReport.deleteMany({ userId: employee._id, clientId: req.clientId }),
      Notification.deleteMany({
        clientId: req.clientId,
        $or: [{ recipient: employee._id }, { sender: employee._id }],
      }),
    ]);

    await User.deleteOne({ _id: employee._id, clientId: req.clientId });

    return sendResponse(res, 200, true, 'Employee and all associated files/records permanently deleted.');
  } catch (error) {
    next(error);
  }
};

exports.uploadEmployeeProfilePhoto = async (req, res, next) => {
  try {
    if (!req.file) {
      return sendResponse(res, 400, false, 'Please select an image file to upload.');
    }

    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr') && req.user._id.toString() !== employee._id.toString()) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot update Admin or other HR details.');
    }

    const ext = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const fileKey = `profiles/${req.clientId}/${employee._id}-${Date.now()}.${ext}`;

    await uploadToR2(req.file.buffer, fileKey, req.file.mimetype);

    const oldKey = employee.profileImageKey;
    employee.profileImageKey = fileKey;
    employee.profileImageUrl = '';
    await employee.save();

    if (oldKey && oldKey !== fileKey) {
      deleteFromR2(oldKey).catch((err) => console.error('Failed to delete old employee photo from R2:', err.message));
    }

    const resolvedEmployee = await resolveUserProfilePhoto(employee);
    return sendResponse(res, 200, true, 'Employee profile photo updated successfully.', resolvedEmployee);
  } catch (error) {
    next(error);
  }
};

exports.deleteEmployeeProfilePhoto = async (req, res, next) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    if (req.user.role === 'hr' && (employee.role === 'admin' || employee.role === 'hr') && req.user._id.toString() !== employee._id.toString()) {
      return sendResponse(res, 403, false, 'Access denied. HR cannot update Admin or other HR details.');
    }

    if (employee.profileImageKey) {
      await deleteFromR2(employee.profileImageKey);
    }

    employee.profileImageKey = '';
    employee.profileImageUrl = '';
    await employee.save();

    const resolvedEmployee = await resolveUserProfilePhoto(employee);
    return sendResponse(res, 200, true, 'Employee profile photo deleted from R2.', resolvedEmployee);
  } catch (error) {
    next(error);
  }
};

exports.onboardEmployee = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      role = 'employee',
      phone = '',
      department = '',
      designation = '',
      joiningDate = new Date(),
      aadhaar = '',
      pan = '',
      temporaryAddress = '',
      permanentAddress = '',
      localGuardianPhone = '',
      reportingManagerName = '',
      reportingManagerEmail = '',
      reportingManagerPhone = '',
      workMode = 'office',
      weekends = [0]
    } = req.body;

    if (!name || !email || !password) {
      return sendResponse(res, 400, false, 'Name, email and password are required.');
    }

    // Role Hierarchy Validation: HR cannot onboard an Admin user
    if (role === 'admin' && req.user.role === 'hr') {
      return sendResponse(res, 403, false, 'Access denied. HR cannot onboard an Admin user.');
    }

    const normalizedEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({ email: normalizedEmail, clientId: req.clientId });
    if (existingUser) {
      return sendResponse(res, 409, false, 'Email is already registered for this company.');
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const employee = await User.create({
      name,
      email: normalizedEmail,
      password: hashedPassword,
      role,
      phone,
      department,
      designation,
      joiningDate: new Date(joiningDate),
      clientId: req.clientId,
      approvalStatus: 'approved',
      isActive: true,
      aadhaar,
      pan,
      temporaryAddress,
      permanentAddress,
      localGuardianPhone,
      reportingManagerName,
      reportingManagerEmail,
      reportingManagerPhone,
      workMode,
      weekends
    });

    return sendResponse(res, 201, true, 'Employee onboarded successfully.', {
      id: employee._id,
      name: employee.name,
      email: employee.email,
      employeeId: employee.employeeId,
      role: employee.role,
      department: employee.department,
      designation: employee.designation,
      workMode: employee.workMode,
      weekends: employee.weekends
    });
  } catch (error) {
    next(error);
  }
};

// === ATTENDANCE MANAGEMENT ===

exports.getAllAttendance = async (req, res, next) => {
  try {
    const { date, userId, status } = req.query;

    if (date) {
      // Fetch all active employees for this client
      const employees = await User.find({ clientId: req.clientId, isActive: true });

      // Fetch all attendance logs for this client and date
      const attendanceFilter = { clientId: req.clientId, date };
      if (userId) attendanceFilter.userId = userId;

      const records = await Attendance.find(attendanceFilter)
        .populate('userId', 'name email employeeId department role')
        .sort({ date: -1 });

      const recordMap = {};
      records.forEach(rec => {
        if (rec.userId) {
          recordMap[rec.userId._id.toString()] = rec;
        }
      });

      let mergedLogs = [];

      employees.forEach(emp => {
        // If filtering by a single user and this is not that user, skip
        if (userId && emp._id.toString() !== userId) return;

        const record = recordMap[emp._id.toString()];
        if (record) {
          mergedLogs.push(record);
        } else {
          // Create virtual absent log
          mergedLogs.push({
            _id: `temp-${emp._id}`,
            userId: {
              _id: emp._id,
              name: emp.name,
              email: emp.email,
              employeeId: emp.employeeId,
              department: emp.department,
              role: emp.role,
              id: emp._id.toString()
            },
            clientId: req.clientId,
            date: date,
            checkInTime: null,
            checkOutTime: null,
            status: 'absent',
            type: 'office',
            totalHours: 0,
            isMarked: false
          });
        }
      });

      // Filter by status if provided
      if (status) {
        mergedLogs = mergedLogs.filter(log => log.status === status);
      }

      // Sort: present first, then alphabetically by employee name
      mergedLogs.sort((a, b) => {
        if (a.status === 'absent' && b.status !== 'absent') return 1;
        if (a.status !== 'absent' && b.status === 'absent') return -1;
        
        const nameA = a.userId?.name || '';
        const nameB = b.userId?.name || '';
        return nameA.localeCompare(nameB);
      });

      const resolvedLogs = await Promise.all(mergedLogs.map(resolveAttendanceSelfies));
      return sendResponse(res, 200, true, 'Attendance records fetched', resolvedLogs);
    } else {
      // Fallback if no date is provided
      const filter = { clientId: req.clientId };
      if (userId) filter.userId = userId;
      if (status) filter.status = status;

      const records = await Attendance.find(filter)
        .populate('userId', 'name email employeeId department role')
        .sort({ date: -1 });

      const resolvedRecords = await Promise.all(records.map(resolveAttendanceSelfies));
      return sendResponse(res, 200, true, 'Attendance records fetched', resolvedRecords);
    }
  } catch (error) {
    next(error);
  }
};

exports.deleteAttendanceSelfie = async (req, res, next) => {
  try {
    const { type = 'both' } = req.query; // 'in' | 'out' | 'both'
    const attendance = await Attendance.findOne({ _id: req.params.id, clientId: req.clientId });
    if (!attendance) {
      return sendResponse(res, 404, false, 'Attendance record not found.');
    }

    const deletions = [];
    if ((type === 'in' || type === 'both') && attendance.checkInSelfie) {
      deletions.push(deleteFromR2(attendance.checkInSelfie));
      attendance.checkInSelfie = '';
    }
    if ((type === 'out' || type === 'both') && attendance.checkOutSelfie) {
      deletions.push(deleteFromR2(attendance.checkOutSelfie));
      attendance.checkOutSelfie = '';
    }

    if (deletions.length > 0) {
      await Promise.allSettled(deletions);
      await attendance.save();
    }

    const resolvedAttendance = await resolveAttendanceSelfies(attendance);
    return sendResponse(res, 200, true, 'Attendance selfie deleted from R2.', resolvedAttendance);
  } catch (error) {
    next(error);
  }
};

exports.getAttendanceReport = async (req, res, next) => {
  try {
    const { month, year, format = 'csv' } = req.query;
    if (!month || !year) {
      return sendResponse(res, 400, false, 'Month and year parameters are required.');
    }

    // Fetch all active employees for this client
    const employees = await User.find({ clientId: req.clientId, isActive: true }).sort({ name: 1 });

    const prefix = `${year}-${String(month).padStart(2, '0')}-`;
    const records = await Attendance.find({
      clientId: req.clientId,
      date: { $regex: new RegExp(`^${prefix}`) }
    }).populate('userId', 'name email employeeId department designation weekends');

    // Build a map: userId -> date -> record
    const recordMap = {};
    records.forEach(r => {
      if (r.userId) {
        const uId = r.userId._id.toString();
        if (!recordMap[uId]) recordMap[uId] = {};
        recordMap[uId][r.date] = r;
      }
    });

    // Compute monthly summaries for all active employees
    const employeeSummaries = {};
    const todayStr = getTodayString();
    const monthNum = parseInt(month, 10);
    const yearNum = parseInt(year, 10);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    employees.forEach(emp => {
      const uId = emp._id.toString();
      const empRecords = recordMap[uId] || {};
      const weekends = emp.weekends || [0];

      let presentDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let wfhDays = 0;
      let weekendDays = 0;

      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const rec = empRecords[dateStr];
        const dayOfWeek = new Date(yearNum, monthNum - 1, d).getDay();

        if (rec) {
          if (['present', 'late', 'half-day'].includes(rec.status)) {
            presentDays++;
          } else if (rec.status === 'wfh') {
            wfhDays++;
          } else if (rec.status === 'leave') {
            leaveDays++;
          } else if (rec.status === 'absent') {
            absentDays++;
          }
        } else {
          if (dateStr <= todayStr) {
            if (weekends.includes(dayOfWeek)) {
              weekendDays++;
            } else {
              absentDays++;
            }
          }
        }
      }

      employeeSummaries[uId] = {
        presentDays,
        absentDays,
        leaveDays,
        wfhDays,
        weekendDays
      };
    });

    if (format === 'json') {
      return sendResponse(res, 200, true, 'Monthly attendance report fetched', records);
    }

    // Default to CSV
    let csv = 'Employee Name,Employee ID,Email,Department,Designation,Total Present Days,Total Absent Days,Total Leave Days,Total WFH Days,Total Weekend Days\n';

    employees.forEach(emp => {
      const uId = emp._id.toString();
      const summary = employeeSummaries[uId] || { presentDays: 0, absentDays: 0, leaveDays: 0, wfhDays: 0, weekendDays: 0 };

      const name = emp.name;
      const empId = emp.employeeId || '';
      const email = emp.email;
      const dept = emp.department || '';
      const des = emp.designation || '';

      csv += `"${name}","${empId}","${email}","${dept}","${des}",${summary.presentDays},${summary.absentDays},${summary.leaveDays},${summary.wfhDays},${summary.weekendDays}\n`;
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=attendance_report_${year}_${month}.csv`);
    return res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
};

exports.correctAttendance = async (req, res, next) => {
  try {
    const { checkInTime, checkOutTime, status, type } = req.body;
    const attendance = await Attendance.findOne({ _id: req.params.id, clientId: req.clientId });

    if (!attendance) {
      return sendResponse(res, 404, false, 'Attendance record not found');
    }

    if (status) attendance.status = status;
    if (type) attendance.type = type;

    if (attendance.status === 'leave' || attendance.status === 'absent') {
      attendance.checkInTime = null;
      attendance.checkOutTime = null;
      attendance.totalHours = 0;
      if (attendance.status === 'leave') {
        attendance.type = 'leave';
      }
    } else {
      if (checkInTime) attendance.checkInTime = new Date(checkInTime);
      if (checkOutTime) attendance.checkOutTime = new Date(checkOutTime);

      const rawCheckIn = attendance.get('checkInTime', null, { getters: false });
      const rawCheckOut = attendance.get('checkOutTime', null, { getters: false });

      const checkInDate = rawCheckIn ? new Date(rawCheckIn) : null;
      const checkOutDate = rawCheckOut ? new Date(rawCheckOut) : null;

      if (checkInDate && checkOutDate && !isNaN(checkInDate.getTime()) && !isNaN(checkOutDate.getTime())) {
        const hours = (checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60);
        attendance.totalHours = parseFloat(hours.toFixed(2));
      } else {
        attendance.totalHours = 0;
      }
    }
    attendance.isMarked = true;

    await attendance.save();

    if (attendance.status === 'absent') {
      const todayStr = getTodayString();
      await sendNotification({
        recipient: attendance.userId,
        sender: req.user._id,
        clientId: req.clientId,
        title: attendance.date === todayStr ? 'Marked Absent Today' : 'Attendance Marked Absent',
        message: `Your attendance for ${attendance.date} has been marked as Absent. Submit a correction request if this was a mistake.`,
        type: 'alert',
        link: '/correction/request',
      });
    }

    return sendResponse(res, 200, true, 'Attendance record corrected successfully', attendance);
  } catch (error) {
    next(error);
  }
};

exports.getEmployeeAttendanceSummary = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { month, year } = req.query;

    if (!month || !year) {
      return sendResponse(res, 400, false, 'Month and year parameters are required.');
    }

    // Verify employee exists and is under this client
    const employee = await User.findOne({ _id: userId, clientId: req.clientId });
    if (!employee) {
      return sendResponse(res, 404, false, 'Employee not found');
    }

    const monthNum = parseInt(month, 10);
    const yearNum = parseInt(year, 10);

    // Get number of days in that month
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    // Query all attendance records for this employee in this month
    const prefix = `${yearNum}-${String(monthNum).padStart(2, '0')}-`;
    const records = await Attendance.find({
      userId,
      clientId: req.clientId,
      date: { $regex: new RegExp(`^${prefix}`) }
    });

    // Create a lookup map of existing records
    const recordMap = {};
    records.forEach(rec => {
      recordMap[rec.date] = rec;
    });

    const empWeekends = employee.weekends || [0];
    const todayStr = getTodayString(); // 'YYYY-MM-DD'
    const days = [];
    let pCount = 0;
    let aCount = 0;
    let clCount = 0;
    let woCount = 0;

    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const rec = recordMap[dateStr];
      const dayOfWeek = new Date(yearNum, monthNum - 1, d).getDay();
      
      let status = '';
      if (rec) {
        if (['present', 'late', 'wfh', 'half-day'].includes(rec.status)) {
          status = 'P';
          pCount++;
        } else if (rec.status === 'leave') {
          status = 'CL';
          clCount++;
        } else if (rec.status === 'absent') {
          status = 'A';
          aCount++;
        } else {
          status = 'P';
          pCount++;
        }
      } else {
        // No record exists. Check if date is in the future.
        if (dateStr > todayStr) {
          status = ''; // future date
        } else {
          // Check if this day is a weekend for this employee
          if (empWeekends.includes(dayOfWeek)) {
            status = 'WO';
            woCount++;
          } else {
            status = 'A'; // past date with no record is Absent
            aCount++;
          }
        }
      }

      days.push({
        day: d,
        date: dateStr,
        status,
        checkInTime: rec?.checkInTime || null,
        checkOutTime: rec?.checkOutTime || null,
        totalHours: rec?.totalHours || 0
      });
    }

    return sendResponse(res, 200, true, 'Employee attendance summary fetched successfully', {
      employee: {
        id: employee._id,
        name: employee.name,
        employeeId: employee.employeeId,
        department: employee.department,
        designation: employee.designation,
        joiningDate: employee.joiningDate,
        weekends: empWeekends
      },
      totals: {
        present: pCount + clCount,
        absent: aCount,
        leaves: clCount,
        weeklyOffs: woCount
      },
      days
    });
  } catch (error) {
    next(error);
  }
};

// === LEAVE MANAGEMENT ===

exports.getAllLeaves = async (req, res, next) => {
  try {
    const { status } = req.query;
    const filter = { clientId: req.clientId };
    if (status) filter.status = status;

    const leaves = await Leave.find(filter)
      .populate('userId', 'name email employeeId department designation')
      .sort({ createdAt: -1 });

    return sendResponse(res, 200, true, 'Leave requests fetched', leaves);
  } catch (error) {
    next(error);
  }
};

exports.approveLeave = async (req, res, next) => {
  try {
    const leave = await Leave.findById(req.params.id);
    if (!leave) {
      return sendResponse(res, 404, false, 'Leave request not found');
    }

    leave.status = 'approved';
    leave.approvedBy = req.user._id;
    leave.approvedAt = new Date();
    await leave.save();

    // Automatically seed/mark Attendance records as 'leave' for this user during dates
    const start = new Date(leave.fromDate);
    const end = new Date(leave.toDate);

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dateStr = getTodayString(d);
      await Attendance.findOneAndUpdate(
        { userId: leave.userId, date: dateStr },
        {
          status: 'leave',
          type: 'leave',
          isMarked: true,
          totalHours: 0,
          checkInTime: null,
          checkOutTime: null
        },
        { upsert: true, new: true }
      );
    }

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: leave.userId,
      title: 'Leave Approved',
      message: 'Your Leave request has been approved.',
      type: 'approval',
      link: '/leave'
    });

    return sendResponse(res, 200, true, 'Leave approved successfully and attendance updated', leave);
  } catch (error) {
    next(error);
  }
};

exports.rejectLeave = async (req, res, next) => {
  try {
    const { adminComment } = req.body;
    if (!adminComment) {
      return sendResponse(res, 400, false, 'Reason / Admin comment is required when rejecting a leave.');
    }

    const leave = await Leave.findById(req.params.id);
    if (!leave) {
      return sendResponse(res, 404, false, 'Leave request not found');
    }

    leave.status = 'rejected';
    leave.adminComment = adminComment;
    leave.approvedBy = req.user._id;
    leave.approvedAt = new Date();
    await leave.save();

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: leave.userId,
      title: 'Leave Rejected',
      message: `Your Leave request has been rejected. Reason: ${adminComment}`,
      type: 'approval',
      link: '/leave'
    });

    return sendResponse(res, 200, true, 'Leave request rejected', leave);
  } catch (error) {
    next(error);
  }
};

// === WFH MANAGEMENT ===

exports.getAllWfh = async (req, res, next) => {
  try {
    const requests = await WFHRequest.find({ clientId: req.clientId })
      .populate('userId', 'name email employeeId department designation')
      .sort({ createdAt: -1 });

    return sendResponse(res, 200, true, 'WFH requests fetched', requests);
  } catch (error) {
    next(error);
  }
};

exports.approveWfh = async (req, res, next) => {
  try {
    const request = await WFHRequest.findById(req.params.id);
    if (!request) {
      return sendResponse(res, 404, false, 'WFH request not found');
    }

    request.status = 'approved';
    request.approvedBy = req.user._id;
    request.approvedAt = new Date();
    await request.save();

    // Mark Attendance for the WFH date(s) as WFH/remote
    if (request.fromDate && request.toDate) {
      let currentDate = new Date(request.fromDate);
      const endDate = new Date(request.toDate);

      while (currentDate <= endDate) {
        const wfhDateStr = getTodayString(currentDate);
        await Attendance.findOneAndUpdate(
          { userId: request.userId, date: wfhDateStr },
          {
            status: 'wfh',
            type: 'remote',
            isMarked: true,
          },
          { upsert: true, new: true }
        );
        currentDate.setDate(currentDate.getDate() + 1);
      }
    } else if (request.date) {
      // Legacy fallback for single date requests
      const wfhDateStr = getTodayString(request.date);
      await Attendance.findOneAndUpdate(
        { userId: request.userId, date: wfhDateStr },
        {
          status: 'wfh',
          type: 'remote',
          isMarked: true,
        },
        { upsert: true, new: true }
      );
    }

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: request.userId,
      title: 'WFH Approved',
      message: 'Your WFH request has been approved.',
      type: 'approval',
      link: '/wfh'
    });

    return sendResponse(res, 200, true, 'WFH request approved', request);
  } catch (error) {
    next(error);
  }
};

exports.rejectWfh = async (req, res, next) => {
  try {
    const { adminComment } = req.body;
    const request = await WFHRequest.findById(req.params.id);
    if (!request) {
      return sendResponse(res, 404, false, 'WFH request not found');
    }

    request.status = 'rejected';
    request.adminComment = adminComment || '';
    request.approvedBy = req.user._id;
    request.approvedAt = new Date();
    await request.save();

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: request.userId,
      title: 'WFH Rejected',
      message: `Your WFH request has been rejected. Reason: ${adminComment || 'No comment provided.'}`,
      type: 'approval',
      link: '/wfh'
    });

    return sendResponse(res, 200, true, 'WFH request rejected', request);
  } catch (error) {
    next(error);
  }
};

// === CORRECTION MANAGEMENT ===

exports.getAllCorrections = async (req, res, next) => {
  try {
    const corrections = await CorrectionRequest.find({ clientId: req.clientId })
      .populate('userId', 'name email employeeId department designation')
      .sort({ createdAt: -1 });
    return sendResponse(res, 200, true, 'Correction requests fetched', corrections);
  } catch (error) {
    next(error);
  }
};

exports.approveCorrection = async (req, res, next) => {
  try {
    const correction = await CorrectionRequest.findById(req.params.id);
    if (!correction) {
      return sendResponse(res, 404, false, 'Correction request not found');
    }

    correction.status = 'approved';
    correction.approvedBy = req.user._id;
    await correction.save();

    // Apply values to the corresponding user's Attendance record
    const dateStr = getTodayString(correction.date);
    
    // Fetch or construct Attendance
    let attendance = await Attendance.findOne({ userId: correction.userId, date: dateStr });
    if (!attendance) {
      attendance = new Attendance({
        userId: correction.userId,
        date: dateStr,
      });
    }

    if (correction.requestedCheckIn) {
      attendance.checkInTime = correction.requestedCheckIn;
    }
    if (correction.requestedCheckOut) {
      attendance.checkOutTime = correction.requestedCheckOut;
    }

    if (attendance.type === 'leave') {
      attendance.type = 'office';
    }

    const rawCheckIn = attendance.get('checkInTime', null, { getters: false });
    const rawCheckOut = attendance.get('checkOutTime', null, { getters: false });

    const checkInDate = rawCheckIn ? new Date(rawCheckIn) : null;
    const checkOutDate = rawCheckOut ? new Date(rawCheckOut) : null;

    if (checkInDate && checkOutDate && !isNaN(checkInDate.getTime()) && !isNaN(checkOutDate.getTime())) {
      const hours = (checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60);
      attendance.totalHours = parseFloat(hours.toFixed(2));
      attendance.status = attendance.totalHours < 4 ? 'half-day' : 'present';
    } else {
      attendance.totalHours = 0;
      attendance.status = 'present';
    }
    attendance.isMarked = true;

    await attendance.save();

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: correction.userId,
      title: 'Correction Approved',
      message: 'Your attendance correction request has been approved.',
      type: 'approval',
      link: '/correction'
    });

    return sendResponse(res, 200, true, 'Correction approved and attendance record updated', correction);
  } catch (error) {
    next(error);
  }
};

exports.rejectCorrection = async (req, res, next) => {
  try {
    const { adminComment } = req.body;
    const correction = await CorrectionRequest.findById(req.params.id);
    if (!correction) {
      return sendResponse(res, 404, false, 'Correction request not found');
    }

    correction.status = 'rejected';
    correction.adminComment = adminComment || '';
    correction.approvedBy = req.user._id;
    await correction.save();

    sendNotification({
      sender: req.user._id,
      clientId: req.clientId,
      recipient: correction.userId,
      title: 'Correction Rejected',
      message: `Your attendance correction request has been rejected. Reason: ${adminComment || 'No comment provided.'}`,
      type: 'approval',
      link: '/correction'
    });

    return sendResponse(res, 200, true, 'Correction request rejected', correction);
  } catch (error) {
    next(error);
  }
};

// === FEEDBACK MANAGEMENT ===

exports.getAllFeedbacks = async (req, res, next) => {
  try {
    const { priority, status } = req.query;
    const filter = { clientId: req.clientId };
    if (priority) filter.priority = priority;
    if (status) filter.status = status;

    const feedbacks = await Feedback.find(filter)
      .populate('userId', 'name email employeeId department designation')
      .sort({ createdAt: -1 });

    return sendResponse(res, 200, true, 'Feedbacks fetched', feedbacks);
  } catch (error) {
    next(error);
  }
};

exports.replyFeedback = async (req, res, next) => {
  try {
    const { adminReply } = req.body;
    if (!adminReply) {
      return sendResponse(res, 400, false, 'Reply content is required.');
    }

    const feedback = await Feedback.findById(req.params.id);
    if (!feedback) {
      return sendResponse(res, 404, false, 'Feedback not found');
    }

    if (feedback.status === 'resolved') {
      return sendResponse(res, 400, false, 'This grievance is already resolved and is read-only.');
    }

    feedback.adminReply = adminReply;
    feedback.repliedBy = req.user._id;
    feedback.repliedAt = new Date();
    feedback.status = req.body.resolve ? 'resolved' : 'in-review';

    await feedback.save();

    await sendNotification({
      recipient: feedback.userId,
      sender: req.user._id,
      clientId: req.clientId,
      title: feedback.status === 'resolved' ? 'Grievance Resolved' : 'HR Replied to Your Feedback',
      message: `${feedback.subject}: ${adminReply.slice(0, 100)}`,
      type: 'feedback',
      link: '/feedback',
    });

    return sendResponse(res, 200, true, 'Reply submitted, status set to in-review', feedback);
  } catch (error) {
    next(error);
  }
};

exports.resolveFeedback = async (req, res, next) => {
  try {
    const feedback = await Feedback.findById(req.params.id);
    if (!feedback) {
      return sendResponse(res, 404, false, 'Feedback not found');
    }

    feedback.status = 'resolved';
    await feedback.save();

    await sendNotification({
      recipient: feedback.userId,
      sender: req.user._id,
      clientId: req.clientId,
      title: 'Grievance Resolved',
      message: `Your grievance '${feedback.subject}' has been marked as resolved.`,
      type: 'feedback',
      link: '/feedback',
    });

    return sendResponse(res, 200, true, 'Feedback marked as resolved', feedback);
  } catch (error) {
    next(error);
  }
};

// === WORK REPORTS ===

exports.getAllWorkReports = async (req, res, next) => {
  try {
    const { date, userId, reviewStatus } = req.query;
    const filter = { clientId: req.clientId };

    if (date) filter.date = date;
    if (userId) filter.userId = userId;
    if (reviewStatus === 'pending') {
      filter.hrReview = null;
    } else if (reviewStatus === 'reviewed' || reviewStatus === 'changes_requested') {
      filter['hrReview.status'] = reviewStatus;
    }

    const reports = await WorkReport.find(filter)
      .populate('userId', 'name email employeeId department designation')
      .populate('hrReview.reviewedBy', 'name role designation')
      .sort({ date: -1 });

    const resolvedReports = await Promise.all(reports.map(resolveWorkReportAttachments));
    return sendResponse(res, 200, true, 'Work reports fetched', resolvedReports);
  } catch (error) {
    next(error);
  }
};

exports.reviewWorkReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    const report = await WorkReport.findOne({ _id: id, clientId: req.clientId });
    if (!report) {
      return sendResponse(res, 404, false, 'Work report not found.');
    }

    const rawStatus = req.body.status ? String(req.body.status).trim() : 'reviewed';
    if (!['reviewed', 'changes_requested'].includes(rawStatus)) {
      return sendResponse(res, 400, false, "Status must be 'reviewed' or 'changes_requested'.");
    }

    const message = typeof req.body.message === 'string' ? req.body.message.trim() : '';
    if (message.length > 2000) {
      return sendResponse(res, 400, false, 'Feedback message cannot exceed 2000 characters.');
    }

    const previousAttachments = Array.isArray(report.hrReview?.attachments) ? report.hrReview.attachments : [];
    let keptAttachments = previousAttachments;
    let droppedKeys = [];

    if (req.body.retainedAttachments !== undefined) {
      let retainedList = req.body.retainedAttachments;
      if (typeof retainedList === 'string') {
        try {
          retainedList = retainedList.trim() ? JSON.parse(retainedList) : [];
        } catch (_) {
          return sendResponse(res, 400, false, "Invalid JSON format for 'retainedAttachments'.");
        }
      }
      if (!Array.isArray(retainedList)) {
        return sendResponse(res, 400, false, "'retainedAttachments' must be an array of keys.");
      }

      const retainedSet = new Set(retainedList.map(String));
      keptAttachments = [];
      previousAttachments.forEach((att) => {
        if (att?.key && retainedSet.has(att.key)) {
          keptAttachments.push(att);
        } else if (att?.key) {
          droppedKeys.push(att.key);
        }
      });
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (keptAttachments.length + files.length > 5) {
      return sendResponse(res, 400, false, 'Maximum 5 images are allowed per HR review.');
    }

    if (!message && keptAttachments.length === 0 && files.length === 0) {
      return sendResponse(res, 400, false, 'Please provide a feedback message or attach at least one image.');
    }

    const validatedFiles = [];
    for (const file of files) {
      const detectedMime = detectImageMimeType(file.buffer);
      if (!detectedMime) {
        return sendResponse(res, 400, false, `Invalid image file '${file.originalname || 'attachment'}'. Only genuine JPEG, PNG, and WebP images are allowed.`);
      }
      const ext = detectedMime === 'image/png' ? 'png' : detectedMime === 'image/webp' ? 'webp' : 'jpg';
      const rand = Math.random().toString(36).slice(2, 8);
      const key = `work-reports/${req.clientId}/reviews/${report._id}/${Date.now()}-${rand}.${ext}`;
      validatedFiles.push({ file, detectedMime, key });
    }

    const newlyUploaded = [];
    for (const item of validatedFiles) {
      await uploadToR2(item.file.buffer, item.key, item.detectedMime);
      newlyUploaded.push({
        key: item.key,
        fileName: item.file.originalname || item.key.split('/').pop(),
        mimeType: item.detectedMime,
        size: item.file.size || item.file.buffer.length,
        uploadedAt: new Date(),
      });
    }

    if (droppedKeys.length > 0) {
      await Promise.allSettled(droppedKeys.map((key) => deleteFromR2(key)));
    }

    const isUpdate = Boolean(report.hrReview);
    const finalAttachments = [...keptAttachments, ...newlyUploaded];

    report.hrReview = {
      status: rawStatus,
      message,
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
      attachments: finalAttachments,
    };

    await report.save();
    await report.populate([
      { path: 'userId', select: 'name email employeeId department designation' },
      { path: 'hrReview.reviewedBy', select: 'name role designation' },
    ]);

    const targetEmployeeId = report.userId?._id ? String(report.userId._id) : String(report.userId);
    if (targetEmployeeId !== String(req.user._id)) {
      let notifTitle = 'HR Reviewed Your Work Report';
      if (isUpdate) {
        notifTitle = 'HR Updated Feedback on Work Report';
      } else if (rawStatus === 'changes_requested') {
        notifTitle = 'Changes Requested on Work Report';
      }

      const notifBody = message
        ? message.slice(0, 120)
        : 'Tap to view feedback and attached image(s).';

      await sendNotification({
        clientId: report.clientId || req.clientId,
        recipient: targetEmployeeId,
        sender: req.user._id,
        title: notifTitle,
        message: notifBody,
        type: 'work_report_review',
        link: `/work-report/${report._id}`,
        extraData: {
          reportId: String(report._id),
        },
      });
    }

    const resolved = await resolveWorkReportAttachments(report);
    return sendResponse(res, 200, true, 'Feedback sent successfully', resolved);
  } catch (error) {
    next(error);
  }
};

// === POLICIES / ANNOUNCEMENTS ===

exports.getPolicies = async (req, res, next) => {
  try {
    const list = await Policy.find({ clientId: req.clientId }).sort({ createdAt: -1 });
    return sendResponse(res, 200, true, 'All policies/announcements fetched for admin', list);
  } catch (error) {
    next(error);
  }
};

exports.createPolicy = async (req, res, next) => {
  try {
    const { title, content, category, isActive = true, targetDepartments = ['all'] } = req.body;
    if (!title || !content || !category) {
      return sendResponse(res, 400, false, 'Title, content, and category are required.');
    }

    const policy = await Policy.create({
      title,
      content,
      category,
      isActive,
      targetDepartments: Array.isArray(targetDepartments) && targetDepartments.length > 0 ? targetDepartments : ['all'],
      createdBy: req.user._id,
      clientId: req.clientId,
    });

    if (policy.isActive) {
      const targets = policy.targetDepartments || ['all'];
      const activeEmployees = await User.find({
        clientId: req.clientId,
        isActive: true,
        role: 'employee',
      }).select('_id department');

      const recipientIds = targets.includes('all')
        ? activeEmployees.map((e) => e._id)
        : activeEmployees
            .filter((e) => targets.includes(normalizeDepartment(e.department)))
            .map((e) => e._id);

      if (recipientIds.length > 0) {
        await sendNotification({
          recipients: recipientIds,
          sender: req.user._id,
          clientId: req.clientId,
          title: `New ${category}: ${title}`,
          message: content.slice(0, 120),
          type: 'alert',
          link: '/policies',
        });
      }
    }

    return sendResponse(res, 201, true, 'Policy created successfully', policy);
  } catch (error) {
    next(error);
  }
};

exports.updatePolicy = async (req, res, next) => {
  try {
    const { title, content, category, isActive, targetDepartments } = req.body;
    const policy = await Policy.findById(req.params.id);
    if (!policy) {
      return sendResponse(res, 404, false, 'Policy not found');
    }

    if (title !== undefined) policy.title = title;
    if (content !== undefined) policy.content = content;
    if (category !== undefined) policy.category = category;
    if (isActive !== undefined) policy.isActive = isActive;
    if (targetDepartments !== undefined) {
      policy.targetDepartments = Array.isArray(targetDepartments) && targetDepartments.length > 0 ? targetDepartments : ['all'];
    }

    await policy.save();
    return sendResponse(res, 200, true, 'Policy updated successfully', policy);
  } catch (error) {
    next(error);
  }
};

exports.deletePolicy = async (req, res, next) => {
  try {
    const policy = await Policy.findByIdAndDelete(req.params.id);
    if (!policy) {
      return sendResponse(res, 404, false, 'Policy not found');
    }
    return sendResponse(res, 200, true, 'Policy deleted successfully');
  } catch (error) {
    next(error);
  }
};

// === ADMIN DASHBOARD ===

exports.getAdminStats = async (req, res, next) => {
  try {
    const todayStr = getTodayString();

    const activeEmployeesCount = await User.countDocuments({ clientId: req.clientId, isActive: true });

    // Today's attendance counters
    const todayAttendance = await Attendance.find({ clientId: req.clientId, date: todayStr });
    
    let presentCount = 0;
    let lateCount = 0;
    let wfhCount = 0;
    let leaveCount = 0;
    let halfDayCount = 0;

    todayAttendance.forEach(a => {
      if (a.status === 'present') presentCount++;
      if (a.status === 'late') lateCount++;
      if (a.status === 'wfh') wfhCount++;
      if (a.status === 'leave') leaveCount++;
      if (a.status === 'half-day') halfDayCount++;
    });

    const officePresent = presentCount + lateCount + halfDayCount;
    const totalPresent = officePresent + wfhCount;

    // Pending requests counters
    const pendingLeaves = await Leave.countDocuments({ clientId: req.clientId, status: 'pending' });
    const pendingWfh = await WFHRequest.countDocuments({ clientId: req.clientId, status: 'pending' });
    const pendingCorrections = await CorrectionRequest.countDocuments({ clientId: req.clientId, status: 'pending' });

    // Feedback counter
    const unresolvedFeedbacks = await Feedback.countDocuments({ clientId: req.clientId, status: { $ne: 'resolved' } });

    return sendResponse(res, 200, true, 'Admin stats fetched', {
      totalEmployees: activeEmployeesCount,
      todayStats: {
        present: totalPresent,
        officePresent,
        absent: Math.max(0, activeEmployeesCount - (totalPresent + leaveCount)),
        wfh: wfhCount,
        leave: leaveCount
      },
      pendingRequests: {
        leaves: pendingLeaves,
        wfh: pendingWfh,
        corrections: pendingCorrections
      },
      unresolvedFeedbacks
    });
  } catch (error) {
    next(error);
  }
};

// === PENDING REGISTRATIONS APPROVAL (Disabled) ===

exports.getPendingRegistrations = async (req, res, next) => {
  return res.status(403).json({
    success: false,
    message: 'Registration approvals are disabled.',
    error: 'FORBIDDEN'
  });
};

exports.approveRegistration = async (req, res, next) => {
  return res.status(403).json({
    success: false,
    message: 'Registration approvals are disabled.',
    error: 'FORBIDDEN'
  });
};

exports.rejectRegistration = async (req, res, next) => {
  return res.status(403).json({
    success: false,
    message: 'Registration approvals are disabled.',
    error: 'FORBIDDEN'
  });
};
