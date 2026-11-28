const config = require('../config/env');
const { promisePool } = require('../config/database');
const { searchRxNav } = require('./sources/rxnavClient');
const { searchOpenFda } = require('./sources/openFdaClient');
const { searchAbdmDrugRegistry } = require('./sources/abdmDrugRegistryClient');
const { upsertMedicineRecord } = require('./medicineSyncService');

function levenshtein(a, b) {
    const s = String(a || '').toLowerCase();
    const t = String(b || '').toLowerCase();
    if (!s.length) return t.length;
    if (!t.length) return s.length;

    const dp = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
    for (let i = 0; i <= s.length; i += 1) dp[i][0] = i;
    for (let j = 0; j <= t.length; j += 1) dp[0][j] = j;

    for (let i = 1; i <= s.length; i += 1) {
        for (let j = 1; j <= t.length; j += 1) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost
            );
        }
    }
    return dp[s.length][t.length];
}

function formatKnowledgeRow(row, isFuzzySuggestion = false) {
    const strengths = row.strength
        ? String(row.strength).split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    return {
        id: row.medicine_id,
        medicineId: row.medicine_id,
        brandName: row.brand_name || row.generic_name,
        genericName: row.generic_name,
        matchType: isFuzzySuggestion
            ? 'Spelling Suggestion'
            : (row.match_type || (row.brand_name ? 'Brand Match' : 'Generic Match')),
        alternativeNames: row.alternative_names || null,
        synonyms: row.synonyms || null,
        activeIngredients: row.active_ingredients || row.generic_name,
        saltComposition: row.salt_composition || null,
        strength: row.strength || null,
        availableStrengths: strengths,
        dosageForm: row.dosage_form || 'Tablet',
        medicineType: row.dosage_form || 'Tablet',
        manufacturer: row.manufacturer || 'Generic / Unspecified',
        country: row.country || 'IN',
        regulatoryAuthority: row.regulatory_authority || 'CDSCO',
        approvalStatus: row.approval_status || 'approved',
        isPrescription: Boolean(row.is_prescription),
        isRestricted: Boolean(row.is_restricted),
        minShelfLifeMonths: Number(row.min_shelf_life_months || config.medicineValidation.minShelfLifeMonths),
        sourceName: row.source_name || 'CureChain',
        sourceIdentifier: row.source_identifier || null,
        verificationLevel: isFuzzySuggestion ? 'Spelling Suggestion' : (row.verification_level || 'Database Match'),
        isFuzzySuggestion
    };
}

async function getCachedExternalSearch(cacheKey) {
    const [rows] = await promisePool.query(
        'SELECT results_json FROM external_search_cache WHERE cache_key = ? AND expires_at > NOW() LIMIT 1',
        [cacheKey]
    );
    if (rows.length === 0) return null;
    try {
        return JSON.parse(rows[0].results_json);
    } catch (e) {
        return null;
    }
}

async function setCachedExternalSearch(cacheKey, sourceName, payload) {
    const ttlHours = config.medicineValidation.cacheTtlHours || 24;
    await promisePool.query(
        `INSERT INTO external_search_cache (cache_key, source_name, results_json, expires_at)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))
         ON DUPLICATE KEY UPDATE
           results_json = VALUES(results_json),
           expires_at = VALUES(expires_at)`,
        [cacheKey, sourceName, JSON.stringify(payload), ttlHours]
    );
}

/**
 * Multi-tier Global Medicine Search:
 * 1. Local indexed CureChain database (`curechain_medicines`)
 * 2. Cached external API results (`external_search_cache`)
 * 3. Live external sources (RxNav / openFDA / ABDM when configured)
 * 4. Fuzzy spelling suggestions (Levenshtein + RxNav approximateTerm)
 */
async function searchCatalog(rawQuery, { page = 1, limit = 15, includeExternal = true } = {}) {
    const query = String(rawQuery || '').trim();
    if (query.length < 2) {
        return {
            available: true,
            query,
            page: 1,
            totalMatches: 0,
            matches: [],
            suggestions: [],
            externalSources: [],
            message: null
        };
    }

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 50);
    const safePage = Math.max(parseInt(page, 10) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    try {
        const likePattern = `%${query}%`;
        const [[countRow]] = await promisePool.query(
            `SELECT COUNT(*) AS total
             FROM curechain_medicines
             WHERE is_active = 1
               AND (
                 brand_name LIKE ? OR
                 generic_name LIKE ? OR
                 active_ingredients LIKE ? OR
                 salt_composition LIKE ? OR
                 synonyms LIKE ? OR
                 alternative_names LIKE ? OR
                 strength LIKE ?
               )`,
            [likePattern, likePattern, likePattern, likePattern, likePattern, likePattern, likePattern]
        );

        const [localRows] = await promisePool.query(
            `SELECT * FROM curechain_medicines
             WHERE is_active = 1
               AND (
                 brand_name LIKE ? OR
                 generic_name LIKE ? OR
                 active_ingredients LIKE ? OR
                 salt_composition LIKE ? OR
                 synonyms LIKE ? OR
                 alternative_names LIKE ? OR
                 strength LIKE ?
               )
             ORDER BY
               CASE
                 WHEN country = 'IN' AND brand_name LIKE ? THEN 0
                 WHEN country = 'IN' AND generic_name LIKE ? THEN 1
                 WHEN brand_name LIKE ? THEN 2
                 WHEN generic_name LIKE ? THEN 3
                 ELSE 4
               END,
               brand_name ASC
             LIMIT ? OFFSET ?`,
            [
                likePattern, likePattern, likePattern, likePattern, likePattern, likePattern, likePattern,
                `${query}%`, `${query}%`, `${query}%`, `${query}%`,
                safeLimit, offset
            ]
        );

        let matches = localRows.map((r) => formatKnowledgeRow(r, false));
        let totalMatches = Number(countRow.total || 0);
        const externalSources = [];
        let approxTerms = [];

        // Tier 1b: Brand-to-Generic Alias lookup (`medicine_brand_aliases`)
        const [aliasRows] = await promisePool.query(
            `SELECT * FROM medicine_brand_aliases
             WHERE is_active = 1
               AND (brand_name LIKE ? OR generic_name LIKE ? OR synonyms LIKE ?)
             ORDER BY CASE WHEN brand_name LIKE ? THEN 0 ELSE 1 END, brand_name ASC
             LIMIT 10`,
            [likePattern, likePattern, likePattern, `${query}%`]
        );

        const resolvedGenerics = new Set();
        for (const a of aliasRows) {
            resolvedGenerics.add(a.generic_name);
            const alreadyIn = matches.some((m) =>
                normEq(m.brandName, a.brand_name) &&
                normEq(m.genericName, a.generic_name) &&
                normEq(m.strength, a.strength)
            );
            if (!alreadyIn) {
                matches.unshift(formatKnowledgeRow({
                    medicine_id: `ALIAS-${a.id}`,
                    brand_name: a.brand_name,
                    generic_name: a.generic_name,
                    match_type: 'Brand Match',
                    strength: a.strength,
                    dosage_form: a.dosage_form,
                    manufacturer: a.manufacturer,
                    country: a.country,
                    regulatory_authority: a.regulatory_authority,
                    is_prescription: a.is_prescription,
                    synonyms: a.synonyms,
                    source_name: a.source_name,
                    verification_level: 'Database Match'
                }, false));
                totalMatches += 1;
            }
        }

        // Tier 2 & 3: Search external APIs if local DB has fewer than 3 matches on page 1
        if (includeExternal && safePage === 1 && matches.length < 3) {
            const cacheKey = `ext_search:${query.toLowerCase()}`;
            const cached = await getCachedExternalSearch(cacheKey);

            if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
                externalSources.push({ source: 'Cache', status: 'hit', count: cached.items.length });
                for (const item of cached.items) {
                    if (!matches.some((m) =>
                        normEq(m.genericName, item.genericName) &&
                        normEq(m.brandName, item.brandName) &&
                        normEq(m.strength, item.strength) &&
                        normEq(m.country, item.country)
                    )) {
                        matches.push(item);
                    }
                }
                approxTerms = cached.approxTerms || [];
            } else {
                const extQuery = resolvedGenerics.size > 0
                    ? Array.from(resolvedGenerics)[0]
                    : query;
                const [rxRes, fdaRes, abdmRes] = await Promise.all([
                    searchRxNav(extQuery, 8),
                    searchOpenFda(extQuery, 8),
                    searchAbdmDrugRegistry(query)
                ]);

                externalSources.push({ source: rxRes.source, available: rxRes.available, count: rxRes.items.length });
                externalSources.push({ source: fdaRes.source, available: fdaRes.available, count: fdaRes.items.length });
                externalSources.push({ source: abdmRes.source, configured: abdmRes.configured, available: abdmRes.available, count: abdmRes.items.length, reason: abdmRes.reason });

                approxTerms = rxRes.approxTerms || [];
                const combinedExternal = [...abdmRes.items, ...rxRes.items, ...fdaRes.items];
                const formattedExternal = [];

                for (const extItem of combinedExternal) {
                    try {
                        const up = await upsertMedicineRecord({
                            ...extItem,
                            verification_level: 'External Source Match'
                        });
                        formattedExternal.push(formatKnowledgeRow({
                            ...extItem,
                            medicine_id: up.medicineId,
                            verification_level: 'External Source Match'
                        }, false));
                    } catch (e) {
                        // ignore individual upsert error
                    }
                }

                if (formattedExternal.length > 0) {
                    await setCachedExternalSearch(cacheKey, 'multi', {
                        items: formattedExternal,
                        approxTerms
                    });
                }

                for (const item of formattedExternal) {
                    if (!matches.some((m) => m.medicineId === item.medicineId)) {
                        matches.push(item);
                    }
                }
                totalMatches = Math.max(totalMatches, matches.length);
            }
        }

        // Tier 4: Fuzzy spelling suggestions when no reliable match found
        let suggestions = [];
        if (matches.length === 0) {
            const [allCandidates] = await promisePool.query(
                'SELECT * FROM curechain_medicines WHERE is_active = 1 LIMIT 600'
            );
            const qLower = query.toLowerCase();
            const scored = allCandidates
                .map((row) => {
                    const bDist = row.brand_name ? levenshtein(qLower, row.brand_name) : 99;
                    const gDist = levenshtein(qLower, row.generic_name);
                    const minDist = Math.min(bDist, gDist);
                    const baseLen = Math.max(qLower.length, 4);
                    return { row, minDist, ratio: minDist / baseLen };
                })
                .filter((x) => x.minDist <= 3 || x.ratio <= 0.4)
                .sort((a, b) => a.minDist - b.minDist)
                .slice(0, 6);

            suggestions = scored.map((s) => formatKnowledgeRow(s.row, true));
        }

        const message = (matches.length === 0 && suggestions.length === 0)
            ? 'Medicine not found in our current database. Please verify the spelling or request manual verification.'
            : null;

        return {
            available: true,
            query,
            page: safePage,
            totalMatches,
            matches: matches.slice(0, safeLimit),
            suggestions,
            approxTerms,
            externalSources,
            message
        };
    } catch (err) {
        console.error('Global medicine search error:', err.message);
        return {
            available: false,
            query,
            page: safePage,
            totalMatches: 0,
            matches: [],
            suggestions: [],
            externalSources: [],
            error: 'Medicine database is currently unavailable. Please request manual verification.'
        };
    }
}

function normEq(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

async function getCatalogItemById(id) {
    if (!id) return null;
    const strId = String(id).trim();

    if (strId.startsWith('CC-')) {
        const [rows] = await promisePool.query(
            'SELECT * FROM curechain_medicines WHERE medicine_id = ? AND is_active = 1 LIMIT 1',
            [strId]
        );
        return rows.length > 0 ? formatKnowledgeRow(rows[0], false) : null;
    }

    if (strId.startsWith('ALIAS-')) {
        const aliasId = parseInt(strId.replace('ALIAS-', ''), 10);
        if (!Number.isNaN(aliasId) && aliasId > 0) {
            const [rows] = await promisePool.query(
                'SELECT * FROM medicine_brand_aliases WHERE id = ? AND is_active = 1 LIMIT 1',
                [aliasId]
            );
            if (rows.length > 0) {
                const a = rows[0];
                return formatKnowledgeRow({
                    medicine_id: `ALIAS-${a.id}`,
                    brand_name: a.brand_name,
                    generic_name: a.generic_name,
                    match_type: 'Brand Match',
                    strength: a.strength,
                    dosage_form: a.dosage_form,
                    manufacturer: a.manufacturer,
                    country: a.country,
                    regulatory_authority: a.regulatory_authority,
                    is_prescription: a.is_prescription,
                    synonyms: a.synonyms,
                    source_name: a.source_name,
                    verification_level: 'Database Match'
                }, false);
            }
        }
        return null;
    }

    const numId = parseInt(strId, 10);
    if (!Number.isNaN(numId) && numId > 0) {
        const [rows] = await promisePool.query(
            'SELECT * FROM medicine_catalog WHERE id = ? AND is_active = 1 LIMIT 1',
            [numId]
        );
        if (rows.length > 0) {
            const r = rows[0];
            return formatKnowledgeRow({
                medicine_id: String(r.id),
                brand_name: r.brand_name,
                generic_name: r.generic_name,
                dosage_form: r.medicine_type,
                manufacturer: r.manufacturer,
                strength: r.available_strengths,
                is_prescription: r.is_prescription,
                is_restricted: r.is_restricted,
                min_shelf_life_months: r.min_shelf_life_months,
                country: 'IN',
                regulatory_authority: 'CDSCO',
                source_name: 'CureChain Catalog',
                verification_level: 'Database Match'
            }, false);
        }
    }
    return null;
}

module.exports = {
    searchCatalog,
    getCatalogItemById,
    levenshtein
};
