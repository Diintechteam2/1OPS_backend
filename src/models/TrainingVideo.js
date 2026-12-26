const mongoose = require('mongoose');

const trainingVideoSchema = new mongoose.Schema(
  {
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: 2000,
    },
    videoKey: {
      type: String,
      required: true,
    },
    thumbnailKey: {
      type: String,
      default: '',
    },
    mimeType: {
      type: String,
      default: 'video/mp4',
    },
    fileSizeBytes: {
      type: Number,
      default: 0,
    },
    durationSeconds: {
      type: Number,
      default: 0,
    },
    targetDepartments: {
      type: [String],
      default: ['all'],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('TrainingVideo', trainingVideoSchema);
