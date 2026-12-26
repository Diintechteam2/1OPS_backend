const mongoose = require('mongoose');

const trainingProgressSchema = new mongoose.Schema(
  {
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    trainingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TrainingVideo',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['not_started', 'in_progress', 'completed'],
      default: 'not_started',
    },
    watchedSeconds: {
      type: Number,
      default: 0,
    },
    lastPositionSeconds: {
      type: Number,
      default: 0,
    },
    durationSeconds: {
      type: Number,
      default: 0,
    },
    progressPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    lastWatchedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

trainingProgressSchema.index(
  { clientId: 1, trainingId: 1, userId: 1 },
  { unique: true }
);

module.exports = mongoose.model('TrainingProgress', trainingProgressSchema);
