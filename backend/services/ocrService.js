const { createWorker } = require('tesseract.js');
const config = require('../config/env');
const { promisePool } = require('../config/database');

const MONTHS = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12
};

function lastDayOfMonth(year, month1Based) {
    return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function toIsoDate(year, month1Based, day) {
    const y = String(year).padStart(4, '0');
    const m = String(month1Based).padStart(2, '0');
    const d = String(day).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function normalizeYear(yRaw) {
    const num = parseInt(yRaw, 10);
    if (Number.isNaN(num)) return null;
    if (String(yRaw).length === 2) {
        return 2000 + num;
    }
    if (num >= 1990 && num <= 2100) return num;
    return null;
}

/**
 * Parses a date string from packaging into { raw, isoDate, precision, year, month, day }.
 * Handles DD/MM/YYYY, MM/YYYY, MM/YY, MMM YYYY, and YYYY-MM-DD.
 */
function parseFlexibleDate(rawStr) {
    if (!rawStr) return null;
    const raw = String(rawStr).trim();
    const policy = config.medicineValidation.expiryMonthOnlyPolicy;

    // 1. YYYY-MM-DD or YYYY/MM/DD
    let m = raw.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/);
    if (m) {
        const y = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        const d = parseInt(m[3], 10);
        return { raw, isoDate: toIsoDate(y, mo, d), precision: 'day', year: y, month: mo, day: d };
    }

    // 2. DD/MM/YYYY or DD-MM-YYYY
    m = raw.match(/\b(0?[1-9]|[12]\d|3[01])[-/](0?[1-9]|1[0-2])[-/](20\d{2})\b/);
    if (m) {
        const d = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        const y = parseInt(m[3], 10);
        return { raw, isoDate: toIsoDate(y, mo, d), precision: 'day', year: y, month: mo, day: d };
    }

    // 3. MM/YYYY or MM-YYYY or MM/YY
    m = raw.match(/\b(0?[1-9]|1[0-2])[-/](20\d{2}|\d{2})\b/);
    if (m) {
        const mo = parseInt(m[1], 10);
        const y = normalizeYear(m[2]);
        if (y) {
            const d = policy === 'start_of_month' ? 1 : lastDayOfMonth(y, mo);
            return { raw, isoDate: toIsoDate(y, mo, d), precision: 'month_year', year: y, month: mo, day: d };
        }
    }

    // 4. MMM YYYY or MMM-YYYY or MMM YY (e.g. DEC 2027, NOV-26)
    m = raw.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[-/. ]\s*(20\d{2}|\d{2})\b/i);
    if (m) {
        const mo = MONTHS[m[1].toLowerCase()];
        const y = normalizeYear(m[2]);
        if (mo && y) {
            const d = policy === 'start_of_month' ? 1 : lastDayOfMonth(y, mo);
            return { raw, isoDate: toIsoDate(y, mo, d), precision: 'month_year', year: y, month: mo, day: d };
        }
    }

    return null;
}

/**
 * Extracts structured packaging details from OCR text without inventing missing values.
 */
function parseMedicineText(rawText) {
    const text = String(rawText || '');
    const normalized = text.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();

    // Strength (e.g. 500 mg, 650mg, 40 IU/ml)
    const strengthMatches = [];
    const strengthRegex = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu\/ml|iu|%)\b/gi;
    let sm;
    while ((sm = strengthRegex.exec(normalized)) !== null) {
        strengthMatches.push(`${sm[1]} ${sm[2].toLowerCase()}`);
    }

    // Batch number
    let batchNumber = null;
    const batchMatch = normalized.match(/(?:B\.?\s*No\.?|Batch\s*(?:No\.?|Number|#)?|Lot\s*(?:No\.?)?)\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9\-/]{2,15})/i);
    if (batchMatch) {
        batchNumber = batchMatch[1].toUpperCase();
    }

    // Manufacturing date
    let manufacturingDate = null;
    const mfgMatch = normalized.match(/(?:MFG|Mfd\.?|Manufactured)\s*(?:Date|Dt\.?)?\s*[:.\-]?\s*([A-Za-z0-9/\- ]{5,16})/i);
    if (mfgMatch) {
        manufacturingDate = parseFlexibleDate(mfgMatch[1]);
    }

    // Expiry date
    let expiryDate = null;
    const expMatch = normalized.match(/(?:EXP|Expiry|Exp\.?\s*Date|Use\s*Before|Best\s*Before)\s*[:.\-]?\s*([A-Za-z0-9/\- ]{4,18})/i);
    if (expMatch) {
        expiryDate = parseFlexibleDate(expMatch[1]);
    }

    return {
        rawText: normalized,
        strengths: [...new Set(strengthMatches)],
        primaryStrength: strengthMatches[0] || null,
        batchNumber,
        manufacturingDate,
        expiryDate
    };
}

/**
 * Runs real Tesseract.js OCR on a local image file.
 */
async function extractTextFromImage(filePath) {
    const worker = await createWorker('eng');
    try {
        const result = await worker.recognize(filePath);
        return {
            text: (result && result.data && result.data.text) ? result.data.text : '',
            confidence: (result && result.data && typeof result.data.confidence === 'number')
                ? Math.round(result.data.confidence)
                : 0
        };
    } finally {
        await worker.terminate();
    }
}

function normalizeStrengthToken(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, '');
}

/**
 * Compares OCR-extracted data with selected catalog medicine and donor-entered expiry.
 */
async function evaluateMedicineVerification({
    selectedMedicine,
    selectedStrength,
    donorEnteredExpiry,
    ocrText,
    ocrConfidence,
    imageQualityOk = true
}) {
    const parsed = parseMedicineText(ocrText);
    const lowerText = parsed.rawText.toLowerCase();
    const minConf = config.medicineValidation.ocrMinConfidence;
    const lowConfidence = ocrConfidence < minConf || parsed.rawText.length < 10;

    // 1. Medicine name comparison
    let medicineNameStatus = 'Unverified';
    let medicineNameMessage = null;

    if (!selectedMedicine) {
        medicineNameStatus = 'Unverified';
        medicineNameMessage = 'Medicine not verified in catalog. Marked for manual admin review.';
    } else if (lowConfidence) {
        medicineNameStatus = 'Unverified';
        medicineNameMessage = 'Unable to read the medicine details clearly. Please upload a clearer photograph.';
    } else {
        const brandTokens = String(selectedMedicine.brandName || '')
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length >= 3);
        const genericTokens = String(selectedMedicine.genericName || '')
            .toLowerCase()
            .split(/[\s+]+/)
            .filter((t) => t.length >= 3);

        const matchedSelected =
            brandTokens.some((t) => lowerText.includes(t)) ||
            genericTokens.some((t) => lowerText.includes(t));

        if (matchedSelected) {
            medicineNameStatus = 'Matched';
        } else {
            // Check if OCR text matches a DIFFERENT medicine in curechain_medicines
            let detectedOther = null;
            try {
                const [catalogRows] = await promisePool.query(
                    'SELECT medicine_id, brand_name, generic_name FROM curechain_medicines WHERE is_active = 1 LIMIT 400'
                );
                for (const row of catalogRows) {
                    if (selectedMedicine && (row.medicine_id === selectedMedicine.medicineId || row.medicine_id === selectedMedicine.id)) continue;
                    const b = row.brand_name ? row.brand_name.toLowerCase() : '';
                    const g = row.generic_name ? row.generic_name.toLowerCase() : '';
                    if ((b.length >= 4 && lowerText.includes(b)) || (g.length >= 5 && lowerText.includes(g))) {
                        detectedOther = `${row.brand_name || row.generic_name} (${row.generic_name})`;
                        break;
                    }
                }
            } catch (e) {
                // ignore catalog lookup error during mismatch check
            }

            if (detectedOther || parsed.rawText.length >= 20) {
                medicineNameStatus = 'Mismatch';
                medicineNameMessage = 'Medicine mismatch detected. The uploaded image does not match the selected medicine.';
            } else {
                medicineNameStatus = 'Unverified';
                medicineNameMessage = 'Unable to read the medicine details clearly. Please upload a clearer photograph.';
            }
        }
    }

    // 2. Strength comparison
    let strengthStatus = 'Unreadable';
    if (parsed.strengths.length > 0 && selectedStrength) {
        const target = normalizeStrengthToken(selectedStrength);
        const hasMatch = parsed.strengths.some((s) => normalizeStrengthToken(s) === target);
        strengthStatus = hasMatch ? 'Matched' : 'Mismatch';
    }

    // 3. Expiry date validation
    const now = new Date();
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const minShelfDate = new Date(todayUtc);
    minShelfDate.setUTCMonth(minShelfDate.getUTCMonth() + config.medicineValidation.minShelfLifeMonths);
    const nearExpiryDate = new Date(todayUtc);
    nearExpiryDate.setUTCMonth(nearExpiryDate.getUTCMonth() + config.medicineValidation.nearExpiryFlagMonths);

    let expiryStatus = 'Unreadable';
    let expiryMessage = null;
    let isExpired = false;
    let belowMinShelfLife = false;
    let nearExpiryFlag = false;
    let expiryMismatch = false;

    const donorDate = donorEnteredExpiry ? new Date(`${donorEnteredExpiry}T00:00:00Z`) : null;
    const ocrDate = parsed.expiryDate ? new Date(`${parsed.expiryDate.isoDate}T00:00:00Z`) : null;

    if (donorDate && !Number.isNaN(donorDate.getTime())) {
        if (donorDate <= todayUtc) {
            expiryStatus = 'Expired';
            isExpired = true;
            expiryMessage = 'This medicine has expired and cannot be donated.';
        } else if (donorDate <= minShelfDate) {
            expiryStatus = 'Expired';
            belowMinShelfLife = true;
            expiryMessage = `Medicine must have at least ${config.medicineValidation.minShelfLifeMonths} months of remaining shelf life.`;
        } else {
            expiryStatus = 'Valid';
            if (donorDate <= nearExpiryDate) {
                nearExpiryFlag = true;
            }
        }
    }

    if (ocrDate && !Number.isNaN(ocrDate.getTime())) {
        if (ocrDate <= todayUtc) {
            expiryStatus = 'Expired';
            isExpired = true;
            expiryMessage = 'This medicine has expired and cannot be donated.';
        } else if (donorDate && !Number.isNaN(donorDate.getTime())) {
            const diffDays = Math.abs(ocrDate - donorDate) / (1000 * 60 * 60 * 24);
            const sameMonthYear =
                ocrDate.getUTCFullYear() === donorDate.getUTCFullYear() &&
                ocrDate.getUTCMonth() === donorDate.getUTCMonth();

            if (parsed.expiryDate.precision === 'month_year' ? !sameMonthYear : diffDays > 31) {
                expiryMismatch = true;
                expiryStatus = 'Mismatch';
                expiryMessage = `Expiry mismatch: packaging shows ${parsed.expiryDate.raw} (${parsed.expiryDate.isoDate}), but form has ${donorEnteredExpiry}.`;
            }
        } else if (expiryStatus === 'Unreadable') {
            expiryStatus = ocrDate <= minShelfDate ? 'Expired' : 'Valid';
            if (ocrDate <= minShelfDate) {
                belowMinShelfLife = true;
                expiryMessage = `Medicine must have at least ${config.medicineValidation.minShelfLifeMonths} months of remaining shelf life.`;
            }
        }
    }

    // 4. Overall status (Never display green "Verified" just because OCR extracted text)
    const imageQualityStatus = imageQualityOk ? 'Good' : 'Poor';
    const batchStatus = parsed.batchNumber ? 'Detected' : 'Not detected';

    let overallStatus = 'Ready for Review';
    if (isExpired || belowMinShelfLife || medicineNameStatus === 'Mismatch' || strengthStatus === 'Mismatch' || expiryMismatch || !imageQualityOk) {
        overallStatus = 'Rejected';
    } else {
        overallStatus = 'PENDING ADMIN VERIFICATION';
    }

    return {
        parsed,
        ocrConfidence,
        lowConfidence,
        checks: {
            medicineName: medicineNameStatus,
            strength: strengthStatus,
            expiryDate: expiryStatus,
            imageQuality: imageQualityStatus,
            batchNumber: batchStatus,
            overallStatus
        },
        flags: {
            isExpired,
            belowMinShelfLife,
            nearExpiryFlag,
            expiryMismatch,
            missingBatch: !parsed.batchNumber,
            unreadableExpiry: !parsed.expiryDate
        },
        messages: {
            medicineNameMessage,
            expiryMessage
        }
    };
}

module.exports = {
    parseFlexibleDate,
    parseMedicineText,
    extractTextFromImage,
    evaluateMedicineVerification
};
