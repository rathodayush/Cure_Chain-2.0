const bcrypt = require('bcrypt');
const { promisePool } = require('../config/database');

const SALT_ROUNDS = 10;

function isBcryptHash(value) {
    return typeof value === 'string' && /^\$2[aby]\$\d{2}\$/.test(value);
}

async function hashPassword(plainPassword) {
    return bcrypt.hash(String(plainPassword), SALT_ROUNDS);
}

/**
 * Verifies a password against a stored bcrypt hash or legacy plaintext password.
 * If a legacy plaintext password matches, it is transparently upgraded to bcrypt.
 */
async function verifyAndMigratePassword(plainPassword, storedPassword, table, idColumn, idValue) {
    if (!plainPassword || !storedPassword) return false;

    if (isBcryptHash(storedPassword)) {
        return bcrypt.compare(String(plainPassword), storedPassword);
    }

    if (String(plainPassword) !== String(storedPassword)) {
        return false;
    }

    try {
        const hashed = await hashPassword(plainPassword);
        await promisePool.query(
            `UPDATE ${table} SET password = ? WHERE ${idColumn} = ?`,
            [hashed, idValue]
        );
    } catch (err) {
        console.error(`Password migration notice (${table}):`, err.message);
    }

    return true;
}

/**
 * Returns a copy of user/admin row without the password field.
 */
function sanitizeAccount(record) {
    if (!record) return null;
    const { password, ...safe } = record;
    return safe;
}

module.exports = {
    hashPassword,
    verifyAndMigratePassword,
    sanitizeAccount
};
