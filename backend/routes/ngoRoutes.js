const express = require('express');
const router = express.Router();
const ngoController = require('../controllers/ngoController');
const { requireNGO } = require('../middleware/authMiddleware');

router.get('/ngodassboard', requireNGO, ngoController.getDashboard);
router.post('/send-request/:id', requireNGO, ngoController.sendRequest);

module.exports = router;
