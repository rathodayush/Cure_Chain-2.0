const { promisePool } = require('../config/database');
const {
    upsertMedicineRecord,
    upsertBrandAlias,
    runFullSync,
    getDatabaseStats
} = require('../services/medicineSyncService');

exports.getDashboard = async (req, res) => {
    try {
        const medSearch = String(req.query.medQ || '').trim();
        const medSql = medSearch
            ? `SELECT * FROM curechain_medicines
               WHERE generic_name LIKE ? OR brand_name LIKE ? OR medicine_id LIKE ? OR synonyms LIKE ?
               ORDER BY id DESC LIMIT 60`
            : 'SELECT * FROM curechain_medicines ORDER BY id DESC LIMIT 40';
        const medParams = medSearch
            ? [`%${medSearch}%`, `%${medSearch}%`, `%${medSearch}%`, `%${medSearch}%`]
            : [];

        const [
            [ngos],
            [donors],
            [medicines],
            [requests],
            medStats,
            [syncLogs],
            [unknownRequests],
            [knowledgeMedicines],
            [duplicateGroups]
        ] = await Promise.all([
            promisePool.query('SELECT * FROM ngos'),
            promisePool.query('SELECT * FROM donors'),
            promisePool.query(
                `SELECT medicines.*, donors.name
                 FROM medicines
                 LEFT JOIN donors ON medicines.donor_id = donors.donor_id
                 ORDER BY medicines.id DESC`
            ),
            promisePool.query(
                `SELECT requests.*,
                        medicines.medicine_name,
                        medicines.quantity,
                        donors.name AS donor_name,
                        ngos.ngo_name
                 FROM requests
                 JOIN medicines ON requests.medicine_id = medicines.id
                 JOIN donors ON medicines.donor_id = donors.donor_id
                 JOIN ngos ON requests.ngo_id = ngos.ngo_id`
            ),
            getDatabaseStats(),
            promisePool.query('SELECT * FROM medicine_sync_logs ORDER BY id DESC LIMIT 20'),
            promisePool.query('SELECT * FROM unknown_medicine_requests ORDER BY id DESC LIMIT 50'),
            promisePool.query(medSql, medParams),
            promisePool.query(
                `SELECT generic_name, COALESCE(brand_name, '') AS brand_name, COALESCE(strength, '') AS strength, COUNT(*) AS variants
                 FROM curechain_medicines
                 WHERE is_active = 1
                 GROUP BY generic_name, COALESCE(brand_name, ''), COALESCE(strength, '')
                 HAVING COUNT(*) > 1
                 LIMIT 20`
            )
        ]);

        const parsedMedicines = medicines.map((m) => {
            let parsedOcr = null;
            if (m.ocr_extracted_data) {
                try {
                    parsedOcr = JSON.parse(m.ocr_extracted_data);
                } catch (e) {
                    parsedOcr = null;
                }
            }
            return { ...m, parsedOcr };
        });

        res.render('mainadmin', {
            admin: req.session.admin,
            ngos,
            donors,
            medicines: parsedMedicines,
            requests,
            medStats,
            syncLogs,
            unknownRequests,
            knowledgeMedicines,
            duplicateGroups,
            query: req.query || {}
        });
    } catch (err) {
        console.error('Admin dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.approveDonor = async (req, res) => {
    try {
        await promisePool.query("UPDATE donors SET status = 'approved' WHERE donor_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve donor error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectDonor = async (req, res) => {
    try {
        await promisePool.query("UPDATE donors SET status = 'rejected' WHERE donor_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject donor error:', err.message);
    }
    res.redirect('/admindass');
};

exports.approveNgo = async (req, res) => {
    try {
        await promisePool.query("UPDATE ngos SET status = 'approved' WHERE ngo_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve NGO error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectNgo = async (req, res) => {
    try {
        await promisePool.query("UPDATE ngos SET status = 'rejected' WHERE ngo_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject NGO error:', err.message);
    }
    res.redirect('/admindass');
};

exports.approveMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        const [rows] = await promisePool.query('SELECT * FROM medicines WHERE id = ?', [req.params.id]);
        if (rows.length === 0) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Medicine not found.'));
        }
        const med = rows[0];
        if (med.packaging_condition === 'opened' || med.packaging_condition === 'damaged') {
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve opened or damaged medicine.'));
        }
        if (new Date(med.expiry_date) <= new Date()) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve expired medicine.'));
        }

        await promisePool.query(
            `UPDATE medicines
             SET status = 'approved',
                 admin_review_status = 'approved',
                 verification_status = 'APPROVED BY ADMIN',
                 rejection_reason = NULL,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [adminId, req.params.id]
        );
    } catch (err) {
        console.error('Approve medicine error:', err.message);
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine donation approved.'));
};

exports.rejectMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const reason = String((req.body && req.body.reason) || 'Failed safety or verification check.').trim();
    try {
        await promisePool.query(
            `UPDATE medicines
             SET status = 'rejected',
                 admin_review_status = 'rejected',
                 verification_status = 'REJECTED BY ADMIN',
                 rejection_reason = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [reason, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Reject medicine error:', err.message);
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine donation rejected.'));
};

exports.flagMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const reason = String((req.body && req.body.flag_reason) || 'Flagged as suspicious by admin for further review.').trim();
    try {
        await promisePool.query(
            `UPDATE medicines
             SET is_flagged = 1,
                 flag_reason = ?,
                 admin_review_status = 'flagged',
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [reason, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Flag medicine error:', err.message);
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine submission flagged for review.'));
};

exports.approveRequest = async (req, res) => {
    try {
        await promisePool.query("UPDATE requests SET status = 'approved' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve request error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectRequest = async (req, res) => {
    try {
        await promisePool.query("UPDATE requests SET status = 'rejected' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject request error:', err.message);
    }
    res.redirect('/admindass');
};

// --- Global Medicine Knowledge Database Admin Controls ---

exports.addKnowledgeMedicine = async (req, res) => {
    try {
        const {
            generic_name,
            brand_name,
            alternative_names,
            synonyms,
            active_ingredients,
            salt_composition,
            strength,
            dosage_form,
            manufacturer,
            country,
            regulatory_authority,
            is_prescription
        } = req.body;

        if (!generic_name || !String(generic_name).trim()) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Generic name is required.'));
        }

        const medPayload = {
            generic_name: String(generic_name).trim(),
            brand_name: brand_name ? String(brand_name).trim() : null,
            alternative_names: alternative_names ? String(alternative_names).trim() : null,
            synonyms: synonyms ? String(synonyms).trim() : null,
            active_ingredients: active_ingredients ? String(active_ingredients).trim() : String(generic_name).trim(),
            salt_composition: salt_composition ? String(salt_composition).trim() : null,
            strength: strength ? String(strength).trim() : null,
            dosage_form: dosage_form ? String(dosage_form).trim() : 'Tablet',
            manufacturer: manufacturer ? String(manufacturer).trim() : null,
            country: country ? String(country).trim() : 'IN',
            regulatory_authority: regulatory_authority ? String(regulatory_authority).trim() : 'CDSCO',
            approval_status: 'approved',
            is_prescription: is_prescription === 'on' || is_prescription === '1' ? 1 : 0,
            source_name: 'Admin Verified',
            verification_level: 'Manual Admin Verification'
        };
        const up = await upsertMedicineRecord(medPayload);
        await upsertBrandAlias(medPayload);

        return res.redirect('/admindass?success=' + encodeURIComponent(`Medicine ${up.medicineId} saved to knowledge database.`));
    } catch (err) {
        console.error('Add knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to add medicine record.'));
    }
};

exports.editKnowledgeMedicine = async (req, res) => {
    try {
        const {
            generic_name,
            brand_name,
            alternative_names,
            synonyms,
            strength,
            dosage_form,
            manufacturer
        } = req.body;
        await promisePool.query(
            `UPDATE curechain_medicines
             SET generic_name = ?,
                 brand_name = ?,
                 alternative_names = ?,
                 synonyms = ?,
                 strength = ?,
                 dosage_form = ?,
                 manufacturer = ?
             WHERE medicine_id = ?`,
            [
                generic_name,
                brand_name || null,
                alternative_names || null,
                synonyms || null,
                strength || null,
                dosage_form || null,
                manufacturer || null,
                req.params.medicineId
            ]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine record updated.'));
    } catch (err) {
        console.error('Edit knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to update medicine record.'));
    }
};

exports.toggleKnowledgeMedicine = async (req, res) => {
    try {
        await promisePool.query(
            'UPDATE curechain_medicines SET is_active = 1 - is_active WHERE medicine_id = ?',
            [req.params.medicineId]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine activation status toggled.'));
    } catch (err) {
        console.error('Toggle knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to toggle medicine status.'));
    }
};

exports.triggerMedicineSync = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        await runFullSync({ triggeredBy: adminId || 'admin', openFdaPages: 2 });
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine database synchronization completed. Check sync logs for details.'));
    } catch (err) {
        console.error('Trigger sync error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Synchronization encountered an error.'));
    }
};

exports.verifyUnknownMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        const [rows] = await promisePool.query(
            'SELECT * FROM unknown_medicine_requests WHERE id = ?',
            [req.params.id]
        );
        if (rows.length === 0) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Unknown medicine request not found.'));
        }
        const r = rows[0];
        const genericName = String(req.body.generic_name || r.generic_name || r.requested_name).trim();
        const brandName = String(req.body.brand_name || r.requested_name).trim();

        const verifiedPayload = {
            generic_name: genericName,
            brand_name: brandName,
            strength: req.body.strength || r.strength || null,
            dosage_form: req.body.dosage_form || r.dosage_form || 'Tablet',
            manufacturer: req.body.manufacturer || r.manufacturer || null,
            country: r.country || 'IN',
            regulatory_authority: r.country === 'US' ? 'US FDA' : 'CDSCO',
            approval_status: 'approved',
            source_name: 'Admin Verified Request',
            verification_level: 'Manual Admin Verification'
        };
        const up = await upsertMedicineRecord(verifiedPayload);
        await upsertBrandAlias(verifiedPayload);

        await promisePool.query(
            `UPDATE unknown_medicine_requests
             SET status = 'verified_added',
                 added_medicine_id = ?,
                 admin_notes = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [up.medicineId, req.body.admin_notes || 'Verified and added to CureChain database.', adminId, req.params.id]
        );

        return res.redirect('/admindass?success=' + encodeURIComponent(`Added ${brandName} (${up.medicineId}) to CureChain database.`));
    } catch (err) {
        console.error('Verify unknown medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to verify unknown medicine request.'));
    }
};

exports.rejectUnknownMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        await promisePool.query(
            `UPDATE unknown_medicine_requests
             SET status = 'rejected',
                 admin_notes = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [req.body.admin_notes || 'Could not be verified.', adminId, req.params.id]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Unknown medicine request rejected.'));
    } catch (err) {
        console.error('Reject unknown medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to reject unknown medicine request.'));
    }
};
