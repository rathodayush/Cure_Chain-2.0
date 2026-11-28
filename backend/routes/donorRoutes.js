const express = require('express');
const router = express.Router();
const donorController = require('../controllers/donorController');
const { requireDonor } = require('../middleware/authMiddleware');
const { uploadMedicineImages } = require('../middleware/uploadMiddleware');
const { verifyCsrf, createRateLimiter } = require('../middleware/securityMiddleware');

const searchLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60 });
const ocrLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 });

router.get('/donordass', requireDonor, donorController.getDashboard);
router.get('/api/donor/session', requireDonor, (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.status(200).json({ authenticated: true, donorId: req.session.user.donor_id });
});

router.get('/api/medicines/search', requireDonor, searchLimiter, donorController.searchMedicines);
router.post('/api/medicines/request-verification', requireDonor, donorController.requestMedicineVerification);

router.post(
    '/api/donor/ocr-analyze',
    requireDonor,
    ocrLimiter,
    uploadMedicineImages.fields([
        { name: 'image_front', maxCount: 1 },
        { name: 'image_back', maxCount: 1 }
    ]),
    verifyCsrf,
    donorController.analyzeMedicineOcr
);

router.post(
    '/donate',
    requireDonor,
    uploadMedicineImages.fields([
        { name: 'image_front', maxCount: 1 },
        { name: 'image_back', maxCount: 1 },
        { name: 'image', maxCount: 1 }
    ]),
    verifyCsrf,
    donorController.postDonate
);

module.exports = router;
