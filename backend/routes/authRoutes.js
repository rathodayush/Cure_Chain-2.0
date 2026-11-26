const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { upload } = require('../middleware/uploadMiddleware');

router.get('/', authController.getHome);
router.post('/', authController.postFeedback);

router.get('/usersLogin', authController.getUsersLogin);
router.post('/usersLogin', upload.single('document'), authController.postRegister);

router.post('/login', authController.postLogin);
router.post('/logout', authController.postLogout);

router.get('/update-password', authController.getUpdatePassword);
router.post('/update-password', authController.postUpdatePassword);

router.get('/adminlogin', authController.getAdminLogin);
router.post('/admin-login', authController.postAdminLogin);

// Informational pages
router.get('/easydonation', (req, res) => res.render('work1'));
router.get('/NGOPatnerships', (req, res) => res.render('work2'));
router.get('/Safe&Verified', (req, res) => res.render('work3'));
router.get('/GlobalImpact', (req, res) => res.render('work4'));

module.exports = router;
