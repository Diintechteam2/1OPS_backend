const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Leave = require('../models/Leave');
const WFHRequest = require('../models/WFHRequest');
const Notification = require('../models/Notification');
const { getTodayString } = require('./dateHelpers');
const { sendNotification } = require('./notificationHelper');

let lastRunSlot = '';

// Scan and trigger notifications for missing attendance / absent employees
const runAttendanceAlerts = async (mode = 'morning') => {
  try {
    const todayStr = getTodayString(); // 'YYYY-MM-DD' in Asia/Kolkata
    const now = new Date();
    const istTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const istDayOfWeek = istTime.getUTCDay(); // 0 (Sun) .. 6 (Sat)

    // IST day bounds in UTC for Leave / WFH / Notification deduplication
    const startOfIstDay = new Date(`${todayStr}T00:00:00+05:30`);
    const endOfIstDay = new Date(`${todayStr}T23:59:59.999+05:30`);

    const employees = await User.find({ role: 'employee', isActive: true });

    for (const emp of employees) {
      // 1. Skip employee's configured weekend days (defaults to Sunday [0])
      const empWeekends = Array.isArray(emp.weekends) && emp.weekends.length > 0 ? emp.weekends : [0];
      if (empWeekends.includes(istDayOfWeek)) continue;

      // 2. Check if employee already marked attendance today (skip unless explicitly marked absent)
      const attendance = await Attendance.findOne({ userId: emp._id, date: todayStr });
      if (attendance && attendance.status !== 'absent') continue;

      // 3. Check if employee has an approved leave today
      const approvedLeave = await Leave.findOne({
        userId: emp._id,
        status: 'approved',
        fromDate: { $lte: endOfIstDay },
        toDate: { $gte: startOfIstDay },
      });
      if (approvedLeave) continue;

      // 4. Check if employee has an approved WFH today
      const approvedWfh = await WFHRequest.findOne({
        userId: emp._id,
        status: 'approved',
        $or: [
          { date: { $gte: startOfIstDay, $lte: endOfIstDay } },
          { fromDate: { $lte: endOfIstDay }, toDate: { $gte: startOfIstDay } },
        ],
      });
      if (approvedWfh) continue;

      if (mode === 'evening') {
        // Avoid duplicate absent alert if already notified today (e.g. manually marked absent)
        const alreadyNotifiedAbsent = await Notification.exists({
          recipient: emp._id,
          title: 'Marked Absent Today',
          createdAt: { $gte: startOfIstDay },
        });

        if (!alreadyNotifiedAbsent) {
          await sendNotification({
            clientId: emp.clientId,
            recipient: emp._id,
            title: 'Marked Absent Today',
            message: `You haven't marked attendance for ${todayStr} and are marked Absent. Submit a correction request if this was a mistake.`,
            type: 'alert',
            link: '/correction/request',
          });
        }

        await sendNotification({
          clientId: emp.clientId,
          recipientRoles: ['admin', 'hr'],
          title: 'Employee Absent Alert',
          message: `${emp.name} (ID: ${emp.employeeId || 'N/A'}) is absent today (${todayStr}).`,
          type: 'alert',
          link: `/client/attendance?date=${todayStr}`,
        });
      } else {
        await sendNotification({
          clientId: emp.clientId,
          recipient: emp._id,
          title: 'Attendance Reminder',
          message: "You haven't marked your attendance yet today. Please clock in.",
          type: 'reminder',
          link: '/attendance',
        });

        await sendNotification({
          clientId: emp.clientId,
          recipientRoles: ['admin', 'hr'],
          title: 'Missing Check-In Alert',
          message: `${emp.name} (ID: ${emp.employeeId || 'N/A'}) has not marked attendance yet today.`,
          type: 'alert',
          link: `/client/attendance?date=${todayStr}`,
        });
      }
    }
  } catch (error) {
    console.error('runAttendanceAlerts error:', error.message);
  }
};

// Start scheduler to run daily at 11:30 AM (morning reminder) and 7:30 PM (evening absent alert) IST
const startScheduler = () => {
  console.log('Daily Attendance Scheduler initialized successfully.');

  setInterval(async () => {
    try {
      const now = new Date();
      const istTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
      const hours = istTime.getUTCHours();
      const minutes = istTime.getUTCMinutes();
      const todayStr = getTodayString();

      let mode = null;
      if (hours === 11 && minutes === 30) mode = 'morning';
      if (hours === 19 && minutes === 30) mode = 'evening';

      if (mode) {
        const slotKey = `${todayStr}-${mode}`;
        if (lastRunSlot === slotKey) return;
        lastRunSlot = slotKey;
        console.log(`Scheduler triggered (${mode}) at ${hours}:${minutes} IST. Running attendance checks...`);
        await runAttendanceAlerts(mode);
      }
    } catch (e) {
      console.error('Scheduler interval loop error:', e.message);
    }
  }, 30000);
};

module.exports = {
  startScheduler,
  runAttendanceAlerts,
};
