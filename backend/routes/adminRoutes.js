const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAdmin } = require('../middleware/authMiddleware');

router.get('/admindass', requireAdmin, adminController.getDashboard);

router.get('/api/admin/session', requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.status(200).json({ authenticated: true, adminId: req.session.admin.admin_id });
});

router.post('/approve-donor/:id', requireAdmin, adminController.approveDonor);
router.post('/reject-donor/:id', requireAdmin, adminController.rejectDonor);

router.post('/approve-ngo/:id', requireAdmin, adminController.approveNgo);
router.post('/reject-ngo/:id', requireAdmin, adminController.rejectNgo);
router.post('/suspend-ngo/:id', requireAdmin, adminController.suspendNgo);

router.post('/approve-medicine/:id', requireAdmin, adminController.approveMedicine);
router.post('/reject-medicine/:id', requireAdmin, adminController.rejectMedicine);
router.post('/flag-medicine/:id', requireAdmin, adminController.flagMedicine);

router.post('/approve-request/:id', requireAdmin, adminController.approveRequest);
router.post('/reject-request/:id', requireAdmin, adminController.rejectRequest);
router.post('/complete-request/:id', requireAdmin, adminController.completeRequest);

router.post('/admin/medicines/add', requireAdmin, adminController.addKnowledgeMedicine);
router.post('/admin/medicines/:medicineId/edit', requireAdmin, adminController.editKnowledgeMedicine);
router.post('/admin/medicines/:medicineId/toggle', requireAdmin, adminController.toggleKnowledgeMedicine);
router.post('/admin/medicines/sync', requireAdmin, adminController.triggerMedicineSync);
router.post('/admin/unknown-medicines/:id/verify', requireAdmin, adminController.verifyUnknownMedicine);
router.post('/admin/unknown-medicines/:id/reject', requireAdmin, adminController.rejectUnknownMedicine);

module.exports = router;
