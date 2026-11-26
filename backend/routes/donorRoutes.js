const express = require('express');
const router = express.Router();
const donorController = require('../controllers/donorController');
const { requireDonor } = require('../middleware/authMiddleware');
const { upload } = require('../middleware/uploadMiddleware');

router.get('/donordass', requireDonor, donorController.getDashboard);
router.post('/donate', requireDonor, upload.single('image'), donorController.postDonate);

module.exports = router;
