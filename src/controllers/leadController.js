const Lead = require('../models/Lead');
const { getTodayString } = require('../utils/dateHelpers');
const sendResponse = require('../utils/sendResponse');

// Create a new lead (Employee / Calling team)
exports.createLead = async (req, res, next) => {
  try {
    const { name, phone, description = '', status = 'new', followUpDate = '' } = req.body;
    if (!name || !phone) {
      return sendResponse(res, 400, false, 'Lead name and phone number are required.');
    }

    const lead = await Lead.create({
      userId: req.user._id,
      clientId: req.clientId,
      date: getTodayString(),
      name,
      phone,
      description,
      status,
      followUpDate,
    });

    return sendResponse(res, 201, true, 'Lead added successfully', lead);
  } catch (error) {
    next(error);
  }
};

// Get logged-in user's leads
exports.getMyLeads = async (req, res, next) => {
  try {
    const { date, status, search } = req.query;
    const filter = { userId: req.user._id, clientId: req.clientId };

    if (date) filter.date = date;
    if (status) filter.status = status;
    if (search) {
      const regex = new RegExp(search.trim(), 'i');
      filter.$or = [{ name: regex }, { phone: regex }, { description: regex }];
    }

    const leads = await Lead.find(filter).sort({ createdAt: -1 });
    return sendResponse(res, 200, true, 'Leads fetched successfully', leads);
  } catch (error) {
    next(error);
  }
};

// Update own lead
exports.updateMyLead = async (req, res, next) => {
  try {
    const { name, phone, description, status, followUpDate } = req.body;
    const lead = await Lead.findOne({ _id: req.params.id, userId: req.user._id, clientId: req.clientId });

    if (!lead) {
      return sendResponse(res, 404, false, 'Lead not found.');
    }

    if (name !== undefined) lead.name = name;
    if (phone !== undefined) lead.phone = phone;
    if (description !== undefined) lead.description = description;
    if (status !== undefined) lead.status = status;
    if (followUpDate !== undefined) lead.followUpDate = followUpDate;

    await lead.save();
    return sendResponse(res, 200, true, 'Lead updated successfully', lead);
  } catch (error) {
    next(error);
  }
};

// Delete own lead
exports.deleteMyLead = async (req, res, next) => {
  try {
    const lead = await Lead.findOneAndDelete({ _id: req.params.id, userId: req.user._id, clientId: req.clientId });
    if (!lead) {
      return sendResponse(res, 404, false, 'Lead not found.');
    }
    return sendResponse(res, 200, true, 'Lead deleted successfully');
  } catch (error) {
    next(error);
  }
};

// Admin/HR: Get all leads for client
exports.getAllLeads = async (req, res, next) => {
  try {
    const { date, userId, status, search } = req.query;
    const filter = { clientId: req.clientId };

    if (date) filter.date = date;
    if (userId) filter.userId = userId;
    if (status) filter.status = status;
    if (search) {
      const regex = new RegExp(search.trim(), 'i');
      filter.$or = [{ name: regex }, { phone: regex }, { description: regex }];
    }

    const leads = await Lead.find(filter)
      .populate('userId', 'name email employeeId department')
      .sort({ createdAt: -1 });

    return sendResponse(res, 200, true, 'All leads fetched successfully', leads);
  } catch (error) {
    next(error);
  }
};
