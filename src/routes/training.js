const express = require('express');
const trainingController = require('../controllers/trainingController');
const authMiddleware = require('../middleware/auth');
const clientSlugVerification = require('../middleware/clientSlugVerification');

const router = express.Router({ mergeParams: true });

router.use(authMiddleware, clientSlugVerification);

router.get('/', trainingController.getMyTrainings);
router.get('/:id', trainingController.getTrainingById);
router.put('/:id/progress', trainingController.updateTrainingProgress);

module.exports = router;
