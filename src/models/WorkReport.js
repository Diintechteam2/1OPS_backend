const mongoose = require('mongoose');

const AttachmentSubSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    fileName: { type: String, default: '' },
    mimeType: { type: String, default: 'image/jpeg' },
    size: { type: Number, default: 0 },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const HrReviewSubSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ['reviewed', 'changes_requested'],
      default: 'reviewed',
    },
    message: { type: String, default: '' },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    reviewedAt: { type: Date, default: Date.now },
    attachments: { type: [AttachmentSubSchema], default: [] },
  },
  { _id: false }
);

const workReportSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      default: null,
    },
    date: {
      type: String, // 'YYYY-MM-DD'
      required: true,
    },
    title: {
      type: String,
      default: '',
    },
    details: {
      type: String,
      default: '',
    },
    tags: {
      type: [String],
      default: [],
    },
    priority: {
      type: Number, // 1 = Low, 2 = Medium, 3 = High
      default: 2,
    },
    attachments: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    hrReview: {
      type: HrReviewSubSchema,
      default: null,
    },
    departmentType: {
      type: String,
      default: '',
    },
    metrics: {
      callsCount: { type: Number, default: 0 },
      answeredCount: { type: Number, default: 0 },
      noResponseCount: { type: Number, default: 0 },
      notConnectedCount: { type: Number, default: 0 },
      leadsCount: { type: Number, default: 0 },
      interestedCount: { type: Number, default: 0 },
      videosCount: { type: Number, default: 0 },
      clientName: { type: String, default: '' },
      deliverableLink: { type: String, default: '' },
      videoStatus: { type: String, default: '' },
    },
  },
  {
    timestamps: true,
  }
);

// One report per user per day
workReportSchema.index({ userId: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('WorkReport', workReportSchema);
