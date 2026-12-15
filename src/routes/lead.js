const express = require('express');
const leadController = require('../controllers/leadController');
const authMiddleware = require('../middleware/auth');
const clientSlugVerification = require('../middleware/clientSlugVerification');

const router = express.Router({ mergeParams: true });

router.use(authMiddleware, clientSlugVerification);

router.post('/', leadController.createLead);
router.get('/my-leads', leadController.getMyLeads);
router.put('/:id', leadController.updateMyLead);
router.delete('/:id', leadController.deleteMyLead);

module.exports = router;
