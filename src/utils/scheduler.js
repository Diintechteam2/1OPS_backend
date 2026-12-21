const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Leave = require('../models/Leave');
const WFHRequest = require('../models/WFHRequest');
const Notification = require('../models/Notification');
const { getTodayString } = require('./dateHelpers');
const { sendNotification } = require('./notificationHelper');

let lastRunSlot = '';

const MARKED_ATTENDANCE_FILTER = (todayStr) => ({
  date: todayStr,
  $or: [
    { checkInTime: { $exists: true, $ne: null } },
    { isMarked: true },
    { status: { $in: ['present', 'late', 'half-day', 'wfh', 'leave'] } },
  ],
});

// Scan and trigger notifications for missing attendance / absent employees
const runAttendanceAlerts = async (mode = 'morning') => {
  const summary = {
    job: mode === 'evening' ? 'absent_alert' : 'checkin_reminder',
    date: getTodayString(),
    totalActive: 0,
    skippedNotJoined: 0,
    skippedWeekend: 0,
    skippedAlreadyMarked: 0,
    skippedOnLeave: 0,
    skippedWfh: 0,
    skippedAlreadyNotified: 0,
    sentCount: 0,
  };

  try {
    const todayStr = summary.date; // 'YYYY-MM-DD' in Asia/Kolkata
    const now = new Date();
    const istTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const istDayOfWeek = istTime.getUTCDay(); // 0 (Sun) .. 6 (Sat)

    // IST day bounds in UTC for Leave / WFH / Notification deduplication
    const startOfIstDay = new Date(`${todayStr}T00:00:00+05:30`);
    const endOfIstDay = new Date(`${todayStr}T23:59:59.999+05:30`);

    // 1. Fetch active, approved employees only
    const employees = await User.find({
      role: 'employee',
      isActive: true,
      $or: [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false } }],
    }).select('_id clientId name employeeId weekends joiningDate');

    summary.totalActive = employees.length;

    // 2. Batch-fetch all user IDs who already marked attendance today (normalize to string Set)
    const markedUserIds = await Attendance.distinct('userId', MARKED_ATTENDANCE_FILTER(todayStr));
    const markedUserSet = new Set(markedUserIds.map((id) => String(id)));

    const empNotifTitle = mode === 'evening' ? 'Marked Absent Today' : 'Attendance Reminder';

    for (const emp of employees) {
      const empIdStr = String(emp._id);

      // Skip if joiningDate is after today in IST
      if (emp.joiningDate) {
        const joinDateStr = getTodayString(new Date(emp.joiningDate));
        if (joinDateStr > todayStr) {
          summary.skippedNotJoined += 1;
          continue;
        }
      }

      // Skip employee's configured weekend days (defaults to Sunday [0])
      const empWeekends = Array.isArray(emp.weekends) && emp.weekends.length > 0 ? emp.weekends : [0];
      if (empWeekends.includes(istDayOfWeek)) {
        summary.skippedWeekend += 1;
        continue;
      }

      // Skip if already marked today (present, late, half-day, wfh, leave, or has checkInTime/isMarked)
      if (markedUserSet.has(empIdStr)) {
        summary.skippedAlreadyMarked += 1;
        continue;
      }

      // Skip if employee has an approved leave today
      const approvedLeave = await Leave.exists({
        userId: emp._id,
        status: 'approved',
        fromDate: { $lte: endOfIstDay },
        toDate: { $gte: startOfIstDay },
      });
      if (approvedLeave) {
        summary.skippedOnLeave += 1;
        continue;
      }

      // Skip if employee has an approved WFH today
      const approvedWfh = await WFHRequest.exists({
        userId: emp._id,
        status: 'approved',
        $or: [
          { date: { $gte: startOfIstDay, $lte: endOfIstDay } },
          { fromDate: { $lte: endOfIstDay }, toDate: { $gte: startOfIstDay } },
        ],
      });
      if (approvedWfh) {
        summary.skippedWfh += 1;
        continue;
      }

      // DB-level idempotency check (prevents duplicate sends on Render restarts/redeploys)
      const alreadyNotified = await Notification.exists({
        recipient: emp._id,
        title: empNotifTitle,
        createdAt: { $gte: startOfIstDay },
      });
      if (alreadyNotified) {
        summary.skippedAlreadyNotified += 1;
        continue;
      }

      // Fresh re-check right before sending in case employee punched in while loop was running
      const markedNow = await Attendance.exists({
        userId: emp._id,
        ...MARKED_ATTENDANCE_FILTER(todayStr),
      });
      if (markedNow) {
        summary.skippedAlreadyMarked += 1;
        continue;
      }

      if (mode === 'evening') {
        await sendNotification({
          clientId: emp.clientId,
          recipient: emp._id,
          title: 'Marked Absent Today',
          message: `You haven't marked attendance for ${todayStr} and are marked Absent. Submit a correction request if this was a mistake.`,
          type: 'alert',
          link: '/correction/request',
        });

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

      summary.sentCount += 1;
    }

    console.log('Attendance scheduler summary:', JSON.stringify(summary));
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
