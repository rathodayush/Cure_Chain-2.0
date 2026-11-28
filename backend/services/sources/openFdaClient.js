const axios = require('axios');
const config = require('../../config/env');

function mapOpenFdaRecord(r) {
    const ingredients = Array.isArray(r.active_ingredients)
        ? r.active_ingredients
        : [];
    const activeNames = ingredients.map((i) => i.name).filter(Boolean).join(' + ');
    const strengths = ingredients.map((i) => i.strength).filter(Boolean).join(' / ');
    const genericName = r.generic_name || activeNames || r.brand_name || 'Unknown';
    const isRx = String(r.product_type || '').toUpperCase().includes('PRESCRIPTION') ? 1 : 0;

    return {
        generic_name: genericName.slice(0, 255),
        brand_name: r.brand_name ? String(r.brand_name).slice(0, 255) : null,
        alternative_names: r.brand_name_base ? String(r.brand_name_base).slice(0, 255) : null,
        active_ingredients: activeNames || genericName,
        salt_composition: ingredients.map((i) => `${i.name} ${i.strength || ''}`.trim()).join(' + ') || null,
        strength: strengths ? strengths.slice(0, 120) : null,
        dosage_form: r.dosage_form ? String(r.dosage_form).slice(0, 120) : null,
        manufacturer: r.labeler_name ? String(r.labeler_name).slice(0, 255) : null,
        country: 'US',
        regulatory_authority: 'US FDA',
        approval_status: r.marketing_category ? `US FDA (${r.marketing_category})` : 'US FDA Listed',
        is_prescription: isRx,
        source_name: 'US FDA openFDA',
        source_identifier: String(r.product_ndc || ''),
        source_url: 'https://open.fda.gov/apis/drug/ndc/',
        verification_level: 'External Source Match'
    };
}

/**
 * Searches US FDA openFDA Drug NDC API (free, public).
 * Country is explicitly tagged as 'US' — never treated as Indian approval.
 */
async function searchOpenFda(query, limit = 15) {
    const baseUrl = config.medicineValidation.openFdaBaseUrl;
    const clean = String(query || '').replace(/["\\]/g, '').trim();
    if (!clean) return { available: true, source: 'US FDA openFDA', items: [] };

    const params = {
        search: `brand_name:"${clean}" OR generic_name:"${clean}" OR active_ingredients.name:"${clean}"`,
        limit
    };
    if (config.medicineValidation.openFdaApiKey) {
        params.api_key = config.medicineValidation.openFdaApiKey;
    }

    try {
        const res = await axios.get(`${baseUrl}/ndc.json`, { params, timeout: 8000 });
        const results = (res.data && Array.isArray(res.data.results)) ? res.data.results : [];
        return {
            available: true,
            source: 'US FDA openFDA',
            items: results.map(mapOpenFdaRecord)
        };
    } catch (err) {
        if (err.response && err.response.status === 404) {
            return { available: true, source: 'US FDA openFDA', items: [] };
        }
        return {
            available: false,
            source: 'US FDA openFDA',
            items: [],
            reason: err.message
        };
    }
}

/**
 * Fetches a paginated batch from openFDA Drug NDC API for database synchronization.
 */
async function fetchOpenFdaBatch({ limit = 50, skip = 0, search = 'finished:true' } = {}) {
    const baseUrl = config.medicineValidation.openFdaBaseUrl;
    const params = { search, limit, skip };
    if (config.medicineValidation.openFdaApiKey) {
        params.api_key = config.medicineValidation.openFdaApiKey;
    }

    const res = await axios.get(`${baseUrl}/ndc.json`, { params, timeout: 30000 });
    const results = (res.data && Array.isArray(res.data.results)) ? res.data.results : [];
    const total = (res.data && res.data.meta && res.data.meta.results && res.data.meta.results.total) || results.length;
    return {
        total,
        items: results.map(mapOpenFdaRecord)
    };
}

module.exports = {
    searchOpenFda,
    fetchOpenFdaBatch,
    mapOpenFdaRecord
};
