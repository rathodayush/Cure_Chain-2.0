const crypto = require('crypto');
const axios = require('axios');
const config = require('../../config/env');

let cachedToken = null;
let tokenExpiresAt = 0;

function isAbdmConfigured() {
    const abdm = config.medicineValidation.abdm;
    return Boolean(abdm.clientId && abdm.clientSecret);
}

async function getAbdmAccessToken() {
    if (cachedToken && Date.now() < tokenExpiresAt - 60000) {
        return cachedToken;
    }

    const abdm = config.medicineValidation.abdm;
    const res = await axios.post(
        abdm.authUrl,
        {
            clientId: abdm.clientId,
            clientSecret: abdm.clientSecret
        },
        {
            headers: {
                'Content-Type': 'application/json',
                'REQUEST-ID': crypto.randomUUID(),
                TIMESTAMP: new Date().toISOString()
            },
            timeout: 8000
        }
    );

    if (!res.data || !res.data.accessToken) {
        throw new Error('ABDM gateway did not return an accessToken.');
    }

    cachedToken = res.data.accessToken;
    const expiresInSec = parseInt(res.data.expiresIn || '3600', 10);
    tokenExpiresAt = Date.now() + expiresInSec * 1000;
    return cachedToken;
}

/**
 * Searches the official ABDM Drug Registry (India) when credentials are configured.
 */
async function searchAbdmDrugRegistry(query) {
    if (!isAbdmConfigured()) {
        return {
            configured: false,
            available: false,
            source: 'ABDM Drug Registry',
            items: [],
            reason: 'ABDM_CLIENT_ID and ABDM_CLIENT_SECRET are required from sandbox.abdm.gov.in.'
        };
    }

    try {
        const token = await getAbdmAccessToken();
        const abdm = config.medicineValidation.abdm;
        const res = await axios.get(`${abdm.baseUrl}/drugs/search`, {
            params: { q: query },
            headers: {
                Authorization: `Bearer ${token}`,
                'REQUEST-ID': crypto.randomUUID(),
                TIMESTAMP: new Date().toISOString(),
                Accept: 'application/json'
            },
            timeout: 8000
        });

        const rawList = Array.isArray(res.data && res.data.results)
            ? res.data.results
            : (Array.isArray(res.data) ? res.data : []);

        const items = rawList.map((d) => ({
            generic_name: d.genericName || d.substanceName || d.name || query,
            brand_name: d.brandName || d.tradeName || null,
            alternative_names: Array.isArray(d.synonyms) ? d.synonyms.join(', ') : null,
            active_ingredients: d.composition || d.genericName || null,
            salt_composition: d.saltComposition || d.composition || null,
            strength: d.strength || null,
            dosage_form: d.dosageForm || d.form || null,
            manufacturer: d.manufacturer || null,
            country: 'IN',
            regulatory_authority: 'ABDM / CDSCO',
            approval_status: d.status || 'approved',
            is_prescription: d.schedule ? 1 : 0,
            source_name: 'ABDM Drug Registry',
            source_identifier: String(d.drugCode || d.id || ''),
            source_url: 'https://drugregistry.abdm.gov.in',
            verification_level: 'External Source Match'
        }));

        return {
            configured: true,
            available: true,
            source: 'ABDM Drug Registry',
            items
        };
    } catch (err) {
        return {
            configured: true,
            available: false,
            source: 'ABDM Drug Registry',
            items: [],
            reason: err.message
        };
    }
}

module.exports = {
    isAbdmConfigured,
    searchAbdmDrugRegistry
};
