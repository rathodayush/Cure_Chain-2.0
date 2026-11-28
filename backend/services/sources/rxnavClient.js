const axios = require('axios');
const config = require('../../config/env');

function parseRxNormConceptName(name) {
    const raw = String(name || '').trim();
    const strengthMatch = raw.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu\/ml|iu|%)(?:\s*\/\s*\d+(?:\.\d+)?\s*(?:mg|ml))?)\b/i);
    const brandMatch = raw.match(/\[([^\]]+)\]\s*$/);
    const formMatch = raw.match(/\b(Oral Tablet|Oral Capsule|Chewable Tablet|Injectable Solution|Oral Solution|Oral Suspension|Topical Cream|Eye Drops|Tablet|Capsule|Syrup|Injection)\b/i);

    let generic = raw
        .replace(/\[[^\]]+\]\s*$/, '')
        .replace(/\b(Oral Tablet|Oral Capsule|Chewable Tablet|Injectable Solution|Oral Solution|Oral Suspension|Topical Cream|Eye Drops)\b/gi, '')
        .trim();

    if (strengthMatch) {
        generic = generic.replace(strengthMatch[0], '').trim();
    }

    return {
        generic_name: generic || raw,
        brand_name: brandMatch ? brandMatch[1].trim() : null,
        strength: strengthMatch ? strengthMatch[1].trim() : null,
        dosage_form: formMatch ? formMatch[1].trim() : null
    };
}

/**
 * Searches US NLM RxNav / RxNorm REST API (free, public, WHO INN aligned).
 */
async function searchRxNav(query, limit = 15) {
    const baseUrl = config.medicineValidation.rxnavBaseUrl;
    try {
        const res = await axios.get(`${baseUrl}/drugs.json`, {
            params: { name: query },
            timeout: 7000
        });

        const groups = (res.data && res.data.drugGroup && res.data.drugGroup.conceptGroup) || [];
        const items = [];

        for (const grp of groups) {
            if (!Array.isArray(grp.conceptProperties)) continue;
            for (const prop of grp.conceptProperties) {
                if (items.length >= limit) break;
                const parsed = parseRxNormConceptName(prop.name);
                items.push({
                    generic_name: parsed.generic_name,
                    brand_name: parsed.brand_name,
                    synonyms: prop.synonym || null,
                    active_ingredients: parsed.generic_name,
                    salt_composition: parsed.generic_name,
                    strength: parsed.strength,
                    dosage_form: parsed.dosage_form,
                    manufacturer: null,
                    country: 'INTL',
                    regulatory_authority: 'NLM RxNorm / WHO INN',
                    approval_status: 'listed',
                    is_prescription: 0,
                    source_name: 'RxNav / RxNorm',
                    source_identifier: String(prop.rxcui || ''),
                    source_url: `https://rxnav.nlm.nih.gov/REST/rxcui/${prop.rxcui}/properties.json`,
                    verification_level: 'External Source Match'
                });
            }
        }

        // If no direct concept match, check approximateTerm for spelling suggestions
        let approxTerms = [];
        if (items.length === 0) {
            try {
                const approxRes = await axios.get(`${baseUrl}/approximateTerm.json`, {
                    params: { term: query, maxEntries: 5 },
                    timeout: 5000
                });
                const candidates = (approxRes.data && approxRes.data.approximateGroup && approxRes.data.approximateGroup.candidate) || [];
                approxTerms = candidates
                    .map((c) => c.name || c.rxcui)
                    .filter(Boolean)
                    .slice(0, 5);
            } catch (e) {
                // ignore approximate fallback errors
            }
        }

        return {
            available: true,
            source: 'RxNav / RxNorm',
            items,
            approxTerms
        };
    } catch (err) {
        return {
            available: false,
            source: 'RxNav / RxNorm',
            items: [],
            approxTerms: [],
            reason: err.message
        };
    }
}

module.exports = {
    searchRxNav,
    parseRxNormConceptName
};
