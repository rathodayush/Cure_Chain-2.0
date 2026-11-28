(function () {
    const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
    const MAX_FILE_BYTES = 5 * 1024 * 1024;
    const MIN_WIDTH = 400;
    const MIN_HEIGHT = 300;
    const BLUR_VARIANCE_THRESHOLD = 35;

    function getCsrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        if (meta) return meta.getAttribute('content') || '';
        const input = document.querySelector('input[name="_csrf"]');
        return input ? input.value : '';
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    /**
     * Checks image resolution and computes Laplacian variance blur score on a canvas.
     */
    function inspectImageQuality(file) {
        return new Promise((resolve) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = function () {
                const width = img.naturalWidth;
                const height = img.naturalHeight;

                const sampleW = Math.min(width, 320);
                const sampleH = Math.max(1, Math.round((height / width) * sampleW));
                const canvas = document.createElement('canvas');
                canvas.width = sampleW;
                canvas.height = sampleH;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, sampleW, sampleH);
                const data = ctx.getImageData(0, 0, sampleW, sampleH).data;

                // Convert to grayscale
                const gray = new Float32Array(sampleW * sampleH);
                for (let i = 0; i < sampleW * sampleH; i += 1) {
                    const idx = i * 4;
                    gray[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
                }

                // 4-neighbor Laplacian variance
                let sum = 0;
                let sumSq = 0;
                let count = 0;
                for (let y = 1; y < sampleH - 1; y += 1) {
                    for (let x = 1; x < sampleW - 1; x += 1) {
                        const c = y * sampleW + x;
                        const lap =
                            gray[c - sampleW] +
                            gray[c + sampleW] +
                            gray[c - 1] +
                            gray[c + 1] -
                            4 * gray[c];
                        sum += lap;
                        sumSq += lap * lap;
                        count += 1;
                    }
                }
                const mean = count ? sum / count : 0;
                const variance = count ? sumSq / count - mean * mean : 0;

                const lowRes = width < MIN_WIDTH || height < MIN_HEIGHT;
                const blurry = variance < BLUR_VARIANCE_THRESHOLD;

                resolve({
                    previewUrl: url,
                    width,
                    height,
                    variance: Math.round(variance),
                    lowRes,
                    blurry,
                    ok: !lowRes && !blurry
                });
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                resolve({ ok: false, lowRes: true, blurry: true, error: 'Invalid image file.' });
            };
            img.src = url;
        });
    }

    document.addEventListener('DOMContentLoaded', function () {
        const medInput = document.getElementById('medSearchInput');
        const suggestionsBox = document.getElementById('medSuggestionsBox');
        const catalogIdInput = document.getElementById('catalogIdInput');
        const selectedBanner = document.getElementById('selectedMedBanner');
        const strengthSelect = document.getElementById('strengthSelect');
        const medTypeInput = document.getElementById('medTypeInput');
        const manualReviewCheck = document.getElementById('manualReviewCheck');
        const manualReviewWrap = document.getElementById('manualReviewWrap');
        const expInput = document.getElementById('expDateInput');
        const expFeedback = document.getElementById('expFeedback');

        const frontInput = document.getElementById('frontImageInput');
        const backInput = document.getElementById('backImageInput');
        const frontDrop = document.getElementById('frontDropZone');
        const backDrop = document.getElementById('backDropZone');
        const frontPreview = document.getElementById('frontPreviewImg');
        const backPreview = document.getElementById('backPreviewImg');
        const frontQualityMsg = document.getElementById('frontQualityMsg');
        const backQualityMsg = document.getElementById('backQualityMsg');
        const frontRetakeBtn = document.getElementById('frontRetakeBtn');
        const backRetakeBtn = document.getElementById('backRetakeBtn');

        const analyzeBtn = document.getElementById('runOcrBtn');
        const ocrSpinner = document.getElementById('ocrLoadingSpinner');
        const ocrResultsBox = document.getElementById('ocrResultsPanel');
        const preloadedFront = document.getElementById('preloadedFrontInput');
        const preloadedBack = document.getElementById('preloadedBackInput');
        const donateForm = document.getElementById('smartDonateForm');
        const submitBtn = document.getElementById('submitDonationBtn');

        if (!medInput || !donateForm) return;

        let searchTimer = null;
        let frontQualityOk = false;
        let hasMismatch = false;
        let hasExpired = false;

        function selectMedicine(item) {
            catalogIdInput.value = item.id;
            medInput.value = item.brandName;
            medTypeInput.value = item.medicineType;
            if (manualReviewCheck) manualReviewCheck.checked = false;
            if (manualReviewWrap) manualReviewWrap.style.display = 'none';

            strengthSelect.innerHTML = '';
            const strengths = (item.availableStrengths && item.availableStrengths.length > 0)
                ? item.availableStrengths
                : (item.strength ? [item.strength] : ['Unspecified']);
            strengths.forEach((s) => {
                const opt = document.createElement('option');
                opt.value = s;
                opt.textContent = s;
                strengthSelect.appendChild(opt);
            });

            selectedBanner.style.display = 'block';
            selectedBanner.innerHTML =
                '<strong>' + escapeHtml(item.matchType || 'Selected') + ':</strong> ' + escapeHtml(item.brandName) +
                ' &rarr; <strong>Generic:</strong> ' + escapeHtml(item.genericName) + ' · ' +
                escapeHtml(item.dosageForm || item.medicineType || '') + ' · ' +
                escapeHtml(item.manufacturer) +
                ' <span style="background:#e0f2fe;color:#0369a1;padding:2px 6px;border-radius:6px;font-size:11px;">' +
                escapeHtml(item.country || 'IN') + ' · ' + escapeHtml(item.regulatoryAuthority || '') + ' · ' + escapeHtml(item.verificationLevel || 'Database Match') +
                '</span>' +
                (item.isPrescription ? ' <span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:6px;font-size:11px;">Rx Requires Admin Review</span>' : '') +
                (item.isRestricted ? ' <span style="background:#fee2e2;color:#991b1b;padding:2px 6px;border-radius:6px;font-size:11px;">Restricted</span>' : '');
            suggestionsBox.style.display = 'none';
        }

        async function performSearch(q) {
            if (q.trim().length < 2) {
                suggestionsBox.style.display = 'none';
                return;
            }
            try {
                const res = await fetch('/api/medicines/search?q=' + encodeURIComponent(q), {
                    credentials: 'same-origin'
                });
                const data = await res.json();
                suggestionsBox.innerHTML = '';
                suggestionsBox.style.display = 'block';

                if (!res.ok || !data.available) {
                    suggestionsBox.innerHTML = '<div class="p-2 text-danger small">' + escapeHtml(data.error || 'Medicine catalog unavailable.') + '</div>';
                    if (manualReviewWrap) manualReviewWrap.style.display = 'block';
                    return;
                }

                if (data.matches.length > 0) {
                    data.matches.forEach((item) => {
                        const row = document.createElement('div');
                        row.className = 'cc-suggest-item';
                        row.innerHTML =
                            '<div><strong>' + escapeHtml(item.brandName) + '</strong> <span style="color:#4b5563;">(Generic: ' + escapeHtml(item.genericName) + ')</span>' +
                            ' <span style="font-size:11px;background:#eef9fe;color:#05516a;padding:1px 6px;border-radius:6px;">' + escapeHtml(item.matchType || 'Brand Match') + ' · ' + escapeHtml(item.country || 'IN') + '</span></div>' +
                            '<div style="font-size:12px;color:#6b7280;">' + escapeHtml(item.dosageForm || item.medicineType || '') + ' · ' + escapeHtml(item.strength || (item.availableStrengths || []).join(', ')) + ' · ' + escapeHtml(item.manufacturer) + '</div>';
                        row.addEventListener('click', () => selectMedicine(item));
                        suggestionsBox.appendChild(row);
                    });
                } else if (data.suggestions.length > 0) {
                    const hdr = document.createElement('div');
                    hdr.style.cssText = 'padding:6px 10px;font-size:12px;background:#fffbeb;color:#92400e;border-bottom:1px solid #fde68a;';
                    hdr.textContent = 'No exact match. Did you mean (verify before selecting):';
                    suggestionsBox.appendChild(hdr);
                    data.suggestions.forEach((item) => {
                        const row = document.createElement('div');
                        row.className = 'cc-suggest-item';
                        row.innerHTML =
                            '<div><strong>' + escapeHtml(item.brandName) + '</strong> (' + escapeHtml(item.genericName) + ')</div>' +
                            '<div style="font-size:12px;color:#6b7280;">' + escapeHtml(item.dosageForm || '') + ' · ' + escapeHtml(item.strength || (item.availableStrengths || []).join(', ')) + '</div>';
                        row.addEventListener('click', () => selectMedicine(item));
                        suggestionsBox.appendChild(row);
                    });
                    if (manualReviewWrap) manualReviewWrap.style.display = 'block';
                } else {
                    suggestionsBox.innerHTML =
                        '<div style="padding:10px;font-size:13px;color:#991b1b;">' +
                        escapeHtml(data.message || 'Medicine not found in our current database. Please verify the spelling or request manual verification.') +
                        ' <button type="button" id="reqUnknownMedBtn" style="margin-left:8px;padding:3px 8px;border:1px solid #00BFFF;border-radius:6px;background:#fff;color:#05516a;cursor:pointer;font-size:12px;">Request Medicine Verification</button>' +
                        '</div>';
                    const reqBtn = document.getElementById('reqUnknownMedBtn');
                    if (reqBtn) {
                        reqBtn.addEventListener('click', async () => {
                            reqBtn.disabled = true;
                            const r = await fetch('/api/medicines/request-verification', {
                                method: 'POST',
                                credentials: 'same-origin',
                                headers: { 'Content-Type': 'application/json', 'x-csrf-token': getCsrfToken() },
                                body: JSON.stringify({ requested_name: medInput.value.trim(), strength: strengthSelect.value || '' })
                            });
                            const d = await r.json();
                            reqBtn.parentElement.innerHTML = '<span style="color:#065f46;font-weight:600;">' + escapeHtml(d.message || 'Verification request submitted.') + '</span>';
                        });
                    }
                    if (manualReviewWrap) manualReviewWrap.style.display = 'block';
                }
            } catch (err) {
                suggestionsBox.style.display = 'block';
                suggestionsBox.innerHTML = '<div style="padding:10px;font-size:13px;color:#991b1b;">Unable to reach medicine catalog. You may submit for manual admin review.</div>';
                if (manualReviewWrap) manualReviewWrap.style.display = 'block';
            }
        }

        medInput.addEventListener('input', function () {
            catalogIdInput.value = '';
            selectedBanner.style.display = 'none';
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => performSearch(medInput.value), 250);
        });

        if (expInput) {
            expInput.addEventListener('change', function () {
                const val = expInput.value;
                if (!val) return;
                const d = new Date(val + 'T00:00:00Z');
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                if (d <= today) {
                    expFeedback.textContent = 'This medicine has expired and cannot be donated.';
                    expFeedback.style.color = '#991b1b';
                    hasExpired = true;
                } else {
                    hasExpired = false;
                    expFeedback.textContent = 'Expiry date entered. Upload packaging photo to cross-verify.';
                    expFeedback.style.color = '#05516a';
                }
            });
        }

        async function handleImageFile(file, side) {
            const previewEl = side === 'front' ? frontPreview : backPreview;
            const msgEl = side === 'front' ? frontQualityMsg : backQualityMsg;
            const retakeBtn = side === 'front' ? frontRetakeBtn : backRetakeBtn;

            if (!file) return;
            if (!ALLOWED_TYPES.includes(file.type)) {
                msgEl.textContent = 'Invalid format. Use JPG, JPEG, PNG, or WEBP.';
                msgEl.style.color = '#991b1b';
                return;
            }
            if (file.size > MAX_FILE_BYTES) {
                msgEl.textContent = 'File exceeds 5 MB maximum upload size.';
                msgEl.style.color = '#991b1b';
                return;
            }

            const q = await inspectImageQuality(file);
            if (q.previewUrl) {
                previewEl.src = q.previewUrl;
                previewEl.style.display = 'block';
            }
            if (retakeBtn) retakeBtn.style.display = 'inline-block';

            if (q.lowRes) {
                msgEl.textContent = 'Poor resolution (' + q.width + 'x' + q.height + '). Minimum 400x300 required.';
                msgEl.style.color = '#991b1b';
                if (side === 'front') frontQualityOk = false;
            } else if (q.blurry) {
                msgEl.textContent = 'Image appears blurry (sharpness ' + q.variance + '). Please retake in good lighting.';
                msgEl.style.color = '#b45309';
                if (side === 'front') frontQualityOk = false;
            } else {
                msgEl.textContent = 'Image quality: Good (' + q.width + 'x' + q.height + ')';
                msgEl.style.color = '#065f46';
                if (side === 'front') frontQualityOk = true;
            }
        }

        function wireDropZone(dropEl, inputEl, side) {
            if (!dropEl || !inputEl) return;
            dropEl.addEventListener('click', () => inputEl.click());
            dropEl.addEventListener('dragover', (e) => {
                e.preventDefault();
                dropEl.style.borderColor = '#00BFFF';
            });
            dropEl.addEventListener('dragleave', () => {
                dropEl.style.borderColor = '#cbd5e1';
            });
            dropEl.addEventListener('drop', (e) => {
                e.preventDefault();
                dropEl.style.borderColor = '#cbd5e1';
                if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                    const dt = new DataTransfer();
                    dt.items.add(e.dataTransfer.files[0]);
                    inputEl.files = dt.files;
                    handleImageFile(e.dataTransfer.files[0], side);
                }
            });
            inputEl.addEventListener('change', () => {
                if (inputEl.files && inputEl.files[0]) {
                    handleImageFile(inputEl.files[0], side);
                }
            });
        }

        wireDropZone(frontDrop, frontInput, 'front');
        wireDropZone(backDrop, backInput, 'back');

        if (frontRetakeBtn) {
            frontRetakeBtn.addEventListener('click', () => {
                frontInput.value = '';
                frontPreview.style.display = 'none';
                frontRetakeBtn.style.display = 'none';
                frontQualityMsg.textContent = '';
                preloadedFront.value = '';
                frontQualityOk = false;
            });
        }
        if (backRetakeBtn) {
            backRetakeBtn.addEventListener('click', () => {
                backInput.value = '';
                backPreview.style.display = 'none';
                backRetakeBtn.style.display = 'none';
                backQualityMsg.textContent = '';
                preloadedBack.value = '';
            });
        }

        if (analyzeBtn) {
            analyzeBtn.addEventListener('click', async function () {
                if (!frontInput.files || !frontInput.files[0]) {
                    alert('Please upload a front photograph of the medicine first.');
                    return;
                }
                ocrSpinner.style.display = 'inline-block';
                analyzeBtn.disabled = true;

                const fd = new FormData();
                fd.append('image_front', frontInput.files[0]);
                if (backInput.files && backInput.files[0]) {
                    fd.append('image_back', backInput.files[0]);
                }
                fd.append('catalog_id', catalogIdInput.value || '');
                fd.append('strength', strengthSelect.value || '');
                fd.append('donor_entered_expiry', expInput.value || '');
                fd.append('image_quality_ok', String(frontQualityOk));

                try {
                    const res = await fetch('/api/donor/ocr-analyze', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'x-csrf-token': getCsrfToken() },
                        body: fd
                    });
                    const data = await res.json();
                    if (!res.ok || !data.ok) {
                        ocrResultsBox.style.display = 'block';
                        ocrResultsBox.innerHTML = '<div style="color:#991b1b;">' + escapeHtml(data.error || 'OCR analysis failed.') + '</div>';
                        return;
                    }

                    preloadedFront.value = data.frontFilename || '';
                    preloadedBack.value = data.backFilename || '';

                    const ev = data.evaluation;
                    const c = ev.checks;
                    hasMismatch = c.medicineName === 'Mismatch' || ev.flags.expiryMismatch;
                    hasExpired = ev.flags.isExpired || ev.flags.belowMinShelfLife;

                    let warnHtml = '';
                    if (ev.messages.medicineNameMessage) {
                        warnHtml += '<div style="color:#991b1b;font-weight:600;margin-top:6px;">' + escapeHtml(ev.messages.medicineNameMessage) + '</div>';
                    }
                    if (ev.messages.expiryMessage) {
                        warnHtml += '<div style="color:#991b1b;font-weight:600;margin-top:6px;">' + escapeHtml(ev.messages.expiryMessage) + '</div>';
                    }

                    ocrResultsBox.style.display = 'block';
                    ocrResultsBox.innerHTML =
                        '<strong>OCR Verification Summary (Confidence: ' + ev.ocrConfidence + '%)</strong>' +
                        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px;margin-top:8px;font-size:13px;">' +
                        '<div>Medicine name: <strong>' + escapeHtml(c.medicineName) + '</strong></div>' +
                        '<div>Strength: <strong>' + escapeHtml(c.strength) + '</strong></div>' +
                        '<div>Expiry date: <strong>' + escapeHtml(c.expiryDate) + '</strong></div>' +
                        '<div>Image quality: <strong>' + escapeHtml(c.imageQuality) + '</strong></div>' +
                        '<div>Batch number: <strong>' + escapeHtml(c.batchNumber) + (ev.parsed.batchNumber ? ' (' + escapeHtml(ev.parsed.batchNumber) + ')' : '') + '</strong></div>' +
                        '<div>Overall status: <strong>' + escapeHtml(c.overallStatus) + '</strong></div>' +
                        '</div>' + warnHtml;

                    if (submitBtn) {
                        submitBtn.disabled = hasMismatch || hasExpired;
                    }
                } catch (err) {
                    ocrResultsBox.style.display = 'block';
                    ocrResultsBox.innerHTML = '<div style="color:#991b1b;">Error running OCR analysis.</div>';
                } finally {
                    ocrSpinner.style.display = 'none';
                    analyzeBtn.disabled = false;
                }
            });
        }

        donateForm.addEventListener('submit', function (e) {
            if (!catalogIdInput.value && !(manualReviewCheck && manualReviewCheck.checked)) {
                e.preventDefault();
                alert('This medicine could not be verified. Please select a medicine from suggestions or check "Submit for Manual Admin Review".');
                return;
            }
            if (hasMismatch) {
                e.preventDefault();
                alert('Medicine mismatch detected. Please resolve the mismatch before submitting.');
                return;
            }
            if (hasExpired) {
                e.preventDefault();
                alert('This medicine has expired and cannot be donated.');
            }
        });
    });
})();
