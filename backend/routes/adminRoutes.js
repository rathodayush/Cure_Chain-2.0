const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAdmin } = require('../middleware/authMiddleware');

router.get('/admindass', requireAdmin, adminController.getDashboard);

router.post('/approve-donor/:id', requireAdmin, adminController.approveDonor);
router.post('/reject-donor/:id', requireAdmin, adminController.rejectDonor);

router.post('/approve-ngo/:id', requireAdmin, adminController.approveNgo);
router.post('/reject-ngo/:id', requireAdmin, adminController.rejectNgo);

router.post('/approve-medicine/:id', requireAdmin, adminController.approveMedicine);
router.post('/reject-medicine/:id', requireAdmin, adminController.rejectMedicine);

router.post('/approve-request/:id', requireAdmin, adminController.approveRequest);
router.post('/reject-request/:id', requireAdmin, adminController.rejectRequest);

module.exports = router;
