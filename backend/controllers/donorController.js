const path = require('path');
const config = require('../config/env');
const { promisePool } = require('../config/database');
const { uploadsDir } = require('../middleware/uploadMiddleware');
const { searchCatalog, getCatalogItemById } = require('../services/medicineCatalogService');
const { extractTextFromImage, evaluateMedicineVerification } = require('../services/ocrService');

const ALLOWED_PACKAGING = new Set(['sealed', 'unopened_blister']);

exports.getDashboard = async (req, res) => {
    try {
        const donor_id = req.session.user.donor_id;

        const [medicines] = await promisePool.query(
            'SELECT * FROM medicines WHERE donor_id = ? ORDER BY id DESC',
            [donor_id]
        );

        const [requestedMedicines] = await promisePool.query(
            `SELECT requests.id,
                    requests.status,
                    requests.fulfillment_status,
                    requests.admin_remarks,
                    requests.rejection_reason,
                    requests.request_date,
                    medicines.medicine_name,
                    COALESCE(requests.quantity, medicines.quantity) AS quantity,
                    ngos.ngo_name
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             JOIN ngos ON requests.ngo_id = ngos.ngo_id
             WHERE medicines.donor_id = ?
             ORDER BY requests.id DESC`,
            [donor_id]
        );

        const [completedDonations] = await promisePool.query(
            `SELECT requests.id,
                    requests.status,
                    requests.fulfillment_status,
                    requests.received_at,
                    medicines.medicine_name,
                    COALESCE(requests.received_quantity, requests.quantity, medicines.quantity) AS quantity,
                    ngos.ngo_name
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             JOIN ngos ON requests.ngo_id = ngos.ngo_id
             WHERE medicines.donor_id = ?
               AND (requests.status = 'completed' OR requests.fulfillment_status = 'received')
             ORDER BY requests.id DESC`,
            [donor_id]
        );

        res.render('donordassboard', {
            user: req.session.user,
            medicines,
            requestedMedicines,
            completedDonations,
            minShelfLifeMonths: config.medicineValidation.minShelfLifeMonths,
            query: req.query || {}
        });
    } catch (err) {
        console.error('Donor dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.searchMedicines = async (req, res) => {
    const result = await searchCatalog(req.query.q, {
        page: req.query.page,
        limit: req.query.limit
    });
    if (!result.available) {
        return res.status(503).json(result);
    }
    return res.json(result);
};

exports.requestMedicineVerification = async (req, res) => {
    try {
        const donor_id = req.session.user.donor_id;
        const requestedName = String(req.body.requested_name || '').trim();
        if (requestedName.length < 2) {
            return res.status(400).json({ ok: false, error: 'Please enter a valid medicine name.' });
        }

        const [result] = await promisePool.query(
            `INSERT INTO unknown_medicine_requests
             (requested_name, generic_name, strength, dosage_form, manufacturer, country, donor_id, notes, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
                requestedName.slice(0, 255),
                req.body.generic_name ? String(req.body.generic_name).trim().slice(0, 255) : null,
                req.body.strength ? String(req.body.strength).trim().slice(0, 120) : null,
                req.body.dosage_form ? String(req.body.dosage_form).trim().slice(0, 120) : null,
                req.body.manufacturer ? String(req.body.manufacturer).trim().slice(0, 255) : null,
                req.body.country ? String(req.body.country).trim().slice(0, 10) : 'IN',
                donor_id,
                req.body.notes ? String(req.body.notes).trim() : null
            ]
        );

        return res.json({
            ok: true,
            requestId: result.insertId,
            message: 'Medicine verification request submitted. An administrator will review and add it if verified.'
        });
    } catch (err) {
        console.error('Request medicine verification error:', err.message);
        return res.status(500).json({ ok: false, error: 'Failed to submit medicine verification request.' });
    }
};

exports.analyzeMedicineOcr = async (req, res) => {
    try {
        const frontFile = req.files && req.files.image_front && req.files.image_front[0];
        const backFile = req.files && req.files.image_back && req.files.image_back[0];

        if (!frontFile) {
            return res.status(400).json({ ok: false, error: 'Front medicine photograph is required for OCR analysis.' });
        }

        const catalogId = req.body.catalog_id ? String(req.body.catalog_id).trim() : null;
        const selectedMedicine = catalogId ? await getCatalogItemById(catalogId) : null;
        const selectedStrength = String(req.body.strength || '').trim();
        const donorEnteredExpiry = String(req.body.donor_entered_expiry || '').trim();
        const imageQualityOk = req.body.image_quality_ok !== 'false' && req.body.image_quality_ok !== '0';

        const frontOcr = await extractTextFromImage(path.join(uploadsDir, frontFile.filename));
        let combinedText = frontOcr.text;
        let avgConfidence = frontOcr.confidence;

        if (backFile) {
            const backOcr = await extractTextFromImage(path.join(uploadsDir, backFile.filename));
            combinedText = `${frontOcr.text}\n${backOcr.text}`;
            avgConfidence = Math.round((frontOcr.confidence + backOcr.confidence) / 2);
        }

        const evaluation = await evaluateMedicineVerification({
            selectedMedicine,
            selectedStrength,
            donorEnteredExpiry,
            ocrText: combinedText,
            ocrConfidence: avgConfidence,
            imageQualityOk
        });

        req.session.pendingOcrAnalysis = {
            frontFilename: frontFile.filename,
            backFilename: backFile ? backFile.filename : null,
            catalogId,
            selectedStrength,
            evaluation,
            analyzedAt: Date.now()
        };

        return res.json({
            ok: true,
            frontFilename: frontFile.filename,
            backFilename: backFile ? backFile.filename : null,
            evaluation
        });
    } catch (err) {
        console.error('OCR analyze error:', err.message);
        return res.status(500).json({
            ok: false,
            error: 'Unable to process image OCR. Please try again with a clearer image.'
        });
    }
};

exports.postDonate = async (req, res) => {
    try {
        const {
            med,
            catalog_id,
            strength,
            type,
            qty,
            exp,
            desc,
            packaging_condition,
            safety_confirmed,
            manual_review_requested,
            preloaded_front_image,
            preloaded_back_image
        } = req.body;
        const donor_id = req.session.user.donor_id;

        const uploadedFront = (req.files && req.files.image_front && req.files.image_front[0]) ||
            (req.files && req.files.image && req.files.image[0]) ||
            null;
        const uploadedBack = (req.files && req.files.image_back && req.files.image_back[0]) || null;

        const sessionOcr = req.session.pendingOcrAnalysis;
        const usingPreloaded = Boolean(
            !uploadedFront &&
            preloaded_front_image &&
            sessionOcr &&
            sessionOcr.frontFilename === preloaded_front_image
        );

        const frontFilename = uploadedFront
            ? uploadedFront.filename
            : (usingPreloaded ? sessionOcr.frontFilename : null);
        const backFilename = uploadedBack
            ? uploadedBack.filename
            : (usingPreloaded && preloaded_back_image === sessionOcr.backFilename ? sessionOcr.backFilename : null);

        if (!frontFilename) {
            return res.redirect('/donordass?error=' + encodeURIComponent('Please upload a front photograph of the medicine packaging.'));
        }

        // Packaging & safety checks
        const packaging = String(packaging_condition || 'sealed').trim();
        if (!ALLOWED_PACKAGING.has(packaging)) {
            return res.redirect('/donordass?error=' + encodeURIComponent('Opened, tampered, or damaged medicines cannot be donated.'));
        }
        if (safety_confirmed !== 'on' && safety_confirmed !== 'true' && safety_confirmed !== '1') {
            return res.redirect('/donordass?error=' + encodeURIComponent('Please confirm the medicine safety & packaging declaration.'));
        }

        // Catalog validation (never trust frontend-only)
        const rawCatalogId = catalog_id ? String(catalog_id).trim() : null;
        const parsedCatalogId = rawCatalogId && /^\d+$/.test(rawCatalogId) ? parseInt(rawCatalogId, 10) : null;
        const catalogItem = rawCatalogId ? await getCatalogItemById(rawCatalogId) : null;
        const manualReview = manual_review_requested === '1' || manual_review_requested === 'true' || manual_review_requested === 'on';

        if (!catalogItem && !manualReview) {
            return res.redirect('/donordass?error=' + encodeURIComponent('This medicine could not be verified. Please select a verified medicine or request manual admin review.'));
        }

        const medicineName = catalogItem ? catalogItem.brandName : String(med || '').trim();
        const genericName = catalogItem ? catalogItem.genericName : null;
        const medicineType = catalogItem ? catalogItem.medicineType : String(type || 'Tablet').trim();
        const manufacturer = catalogItem ? catalogItem.manufacturer : null;
        const selectedStrength = String(strength || '').trim() || (catalogItem && catalogItem.availableStrengths[0]) || null;

        if (!medicineName) {
            return res.redirect('/donordass?error=' + encodeURIComponent('Medicine name is required.'));
        }

        const quantity = parseInt(qty, 10);
        if (Number.isNaN(quantity) || quantity <= 0) {
            return res.redirect('/donordass?error=' + encodeURIComponent('Invalid quantity.'));
        }

        const expiryDateObj = new Date(`${exp}T00:00:00Z`);
        if (!exp || Number.isNaN(expiryDateObj.getTime())) {
            return res.redirect('/donordass?error=' + encodeURIComponent('Invalid expiry date.'));
        }

        const now = new Date();
        const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        if (expiryDateObj <= todayUtc) {
            return res.redirect('/donordass?error=' + encodeURIComponent('This medicine has expired and cannot be donated.'));
        }

        const minMonths = catalogItem ? catalogItem.minShelfLifeMonths : config.medicineValidation.minShelfLifeMonths;
        const minExpiry = new Date(todayUtc);
        minExpiry.setUTCMonth(minExpiry.getUTCMonth() + minMonths);
        if (expiryDateObj <= minExpiry) {
            return res.redirect('/donordass?error=' + encodeURIComponent(`Medicine expiry must be at least ${minMonths} months ahead.`));
        }

        // Duplicate submission check
        const [dupRows] = await promisePool.query(
            `SELECT id FROM medicines
             WHERE donor_id = ? AND medicine_name = ? AND expiry_date = ? AND quantity = ? AND status = 'pending'
             LIMIT 1`,
            [donor_id, medicineName, exp, quantity]
        );
        if (dupRows.length > 0) {
            return res.redirect('/donordass?error=' + encodeURIComponent('A pending donation with these exact details already exists.'));
        }

        // Server-side OCR evaluation (reuse session analysis if matching, else run OCR now)
        let evaluation;
        if (usingPreloaded && sessionOcr.evaluation && String(sessionOcr.catalogId || '') === String(rawCatalogId || '')) {
            evaluation = sessionOcr.evaluation;
        } else {
            const frontOcr = await extractTextFromImage(path.join(uploadsDir, frontFilename));
            let combinedText = frontOcr.text;
            let avgConf = frontOcr.confidence;
            if (backFilename) {
                const backOcr = await extractTextFromImage(path.join(uploadsDir, backFilename));
                combinedText = `${frontOcr.text}\n${backOcr.text}`;
                avgConf = Math.round((frontOcr.confidence + backOcr.confidence) / 2);
            }
            evaluation = await evaluateMedicineVerification({
                selectedMedicine: catalogItem,
                selectedStrength,
                donorEnteredExpiry: exp,
                ocrText: combinedText,
                ocrConfidence: avgConf,
                imageQualityOk: true
            });
        }

        // Block mismatches & expired detections
        if (evaluation.checks.medicineName === 'Mismatch') {
            return res.redirect('/donordass?error=' + encodeURIComponent('Medicine mismatch detected. The uploaded image does not match the selected medicine.'));
        }
        if (evaluation.flags.isExpired) {
            return res.redirect('/donordass?error=' + encodeURIComponent('This medicine has expired and cannot be donated.'));
        }
        if (evaluation.flags.expiryMismatch) {
            return res.redirect('/donordass?error=' + encodeURIComponent(evaluation.messages.expiryMessage || 'Expiry date on packaging does not match the entered expiry date.'));
        }

        // Build safety/review flags for Admin
        const flagReasons = [];
        if (!catalogItem) flagReasons.push('Unverified medicine name (manual review)');
        if (catalogItem && catalogItem.isPrescription) flagReasons.push('Prescription-only medicine');
        if (catalogItem && catalogItem.isRestricted) flagReasons.push('Restricted / cold-chain medicine');
        if (evaluation.flags.nearExpiryFlag) flagReasons.push('Approaching expiry window');
        if (evaluation.flags.missingBatch) flagReasons.push('Batch number not detected by OCR');
        if (evaluation.flags.unreadableExpiry) flagReasons.push('Expiry date unreadable by OCR');
        if (evaluation.lowConfidence) flagReasons.push('Low OCR confidence');

        const isFlagged = flagReasons.length > 0 ? 1 : 0;
        const ocrDetectedExpiry = evaluation.parsed.expiryDate ? evaluation.parsed.expiryDate.isoDate : null;
        const mfgDate = evaluation.parsed.manufacturingDate ? evaluation.parsed.manufacturingDate.isoDate : null;

        let verificationLevel = 'Pending Review';
        if (!catalogItem) {
            verificationLevel = 'Unknown Medicine';
        } else if (evaluation.checks.medicineName === 'Matched') {
            verificationLevel = 'Image Details Matched';
        } else if (catalogItem.verificationLevel === 'External Source Match') {
            verificationLevel = 'External Source Match';
        } else {
            verificationLevel = 'Database Match';
        }

        await promisePool.query(
            `INSERT INTO medicines
             (medicine_name, generic_name, strength, medicine_type, manufacturer, catalog_id, knowledge_medicine_id, source_country,
              quantity, batch_number, manufacturing_date, expiry_date, donor_entered_expiry, ocr_detected_expiry,
              description, image, medicine_image_front, medicine_image_back, ocr_extracted_data,
              donor_id, status, verification_status, verification_level, admin_review_status, packaging_condition,
              is_prescription, is_flagged, flag_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'PENDING ADMIN VERIFICATION', ?, 'pending', ?, ?, ?, ?)`,
            [
                medicineName,
                genericName,
                selectedStrength,
                medicineType,
                manufacturer,
                parsedCatalogId,
                catalogItem ? catalogItem.medicineId : null,
                catalogItem ? catalogItem.country : null,
                quantity,
                evaluation.parsed.batchNumber,
                mfgDate,
                exp,
                exp,
                ocrDetectedExpiry,
                String(desc || '').trim(),
                frontFilename,
                frontFilename,
                backFilename,
                JSON.stringify(evaluation),
                donor_id,
                verificationLevel,
                packaging,
                catalogItem && catalogItem.isPrescription ? 1 : 0,
                isFlagged,
                flagReasons.join('; ') || null
            ]
        );

        req.session.pendingOcrAnalysis = null;

        return res.redirect('/donordass?success=' + encodeURIComponent('Medicine donated! Status: PENDING ADMIN VERIFICATION.'));
    } catch (err) {
        console.error('Donate error:', err.message);
        res.status(500).send('Medicine insert error');
    }
};
