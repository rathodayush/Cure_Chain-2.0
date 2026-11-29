const express = require('express');
const router = express.Router();
const ngoController = require('../controllers/ngoController');
const { requireNGO } = require('../middleware/authMiddleware');

router.get('/ngodassboard', requireNGO, ngoController.getDashboard);
router.get('/api/ngo/session', requireNGO, (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.status(200).json({ authenticated: true, ngoId: req.session.user.ngo_id });
});
router.post('/send-request/:id', requireNGO, ngoController.sendRequest);
router.post('/ngo/requests/:id/receive', requireNGO, ngoController.confirmReceipt);
router.post('/ngo/distributions', requireNGO, ngoController.addDistribution);

module.exports = router;
