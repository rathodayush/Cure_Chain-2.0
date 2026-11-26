const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAdmin } = require('../middleware/authMiddleware');

router.get('/admindass', requireAdmin, adminController.getDashboard);

router.get('/approve-donor/:id', requireAdmin, adminController.approveDonor);
router.get('/reject-donor/:id', requireAdmin, adminController.rejectDonor);

router.get('/approve-ngo/:id', requireAdmin, adminController.approveNgo);
router.get('/reject-ngo/:id', requireAdmin, adminController.rejectNgo);

router.get('/approve-medicine/:id', requireAdmin, adminController.approveMedicine);
router.get('/reject-medicine/:id', requireAdmin, adminController.rejectMedicine);

router.get('/approve-request/:id', requireAdmin, adminController.approveRequest);
router.get('/reject-request/:id', requireAdmin, adminController.rejectRequest);

module.exports = router;
