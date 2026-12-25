/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
const Database = require('better-sqlite3');
const { config } = require('../utils/config');
const path = require('path');
const fs = require('fs');
const { logToken } = require('../utils/tokenLog');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', config.DB_NAME || 'store.db');

let db;

function getDb() {
    if (!db) {
        fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
        db = new Database(DB_PATH);
        db.pragma('journal_mode = WAL');
    }
    return db;
}

function initDb() {
    const database = getDb();

    database.exec(`
        CREATE TABLE IF NOT EXISTS token (
            user_id TEXT PRIMARY KEY,
            token TEXT NOT NULL,
            notify_channel TEXT,
            auto_quest INTEGER DEFAULT 0,
            language TEXT DEFAULT 'en',
            quests_completed INTEGER DEFAULT 0,
            last_quest_name TEXT,
            last_completed_at REAL,
            token_valid INTEGER DEFAULT 1
        )
    `);

    database.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_auto_quests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            token TEXT NOT NULL,
            q_id TEXT NOT NULL,
            q_name TEXT NOT NULL,
            quest_config TEXT NOT NULL,
            execute_at REAL NOT NULL
        )
    `);

    database.exec(`
        CREATE TABLE IF NOT EXISTS bot_settings (
            key TEXT PRIMARY KEY,
            value TEXT
        )
    `);

    database.exec(`
        CREATE TABLE IF NOT EXISTS blacklist (
            user_id TEXT PRIMARY KEY,
            reason TEXT,
            by_user_id TEXT,
            created_at REAL
        )
    `);

    // طابور Auto All — يكمل بعد إعادة تشغيل البوت
    database.exec(`
        CREATE TABLE IF NOT EXISTS active_queues (
            user_id TEXT PRIMARY KEY,
            token TEXT NOT NULL,
            mode TEXT NOT NULL,
            quests_json TEXT NOT NULL,
            current_index INTEGER DEFAULT 0,
            ok_count INTEGER DEFAULT 0,
            fail_count INTEGER DEFAULT 0,
            ok_names TEXT DEFAULT '[]',
            fail_names TEXT DEFAULT '[]',
            status TEXT DEFAULT 'running',
            updated_at REAL NOT NULL,
            created_at REAL NOT NULL
        )
    `);

    // بروكسيات Webshare وغيرها
    database.exec(`
        CREATE TABLE IF NOT EXISTS proxies (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            host TEXT NOT NULL,
            port INTEGER NOT NULL,
            username TEXT,
            password TEXT,
            label TEXT,
            enabled INTEGER DEFAULT 1,
            fail_count INTEGER DEFAULT 0,
            created_at REAL NOT NULL,
            UNIQUE(host, port)
        )
    `);

    // ربط المستخدم ببروكسي (أثناء الجلسة)
    database.exec(`
        CREATE TABLE IF NOT EXISTS user_proxy (
            user_id TEXT PRIMARY KEY,
            proxy_id INTEGER NOT NULL,
            assigned_at REAL NOT NULL,
            FOREIGN KEY(proxy_id) REFERENCES proxies(id)
        )
    `);

    // Safe migrations
    const migrations = [
        'ALTER TABLE token ADD COLUMN notify_channel TEXT',
        'ALTER TABLE token ADD COLUMN auto_quest INTEGER DEFAULT 0',
        'ALTER TABLE token ADD COLUMN language TEXT DEFAULT \'en\'',
        'ALTER TABLE token ADD COLUMN quests_completed INTEGER DEFAULT 0',
        'ALTER TABLE token ADD COLUMN last_quest_name TEXT',
        'ALTER TABLE token ADD COLUMN last_completed_at REAL',
        'ALTER TABLE token ADD COLUMN token_valid INTEGER DEFAULT 1',
        'ALTER TABLE token ADD COLUMN quiet_mode INTEGER DEFAULT 0',
        'ALTER TABLE token ADD COLUMN started INTEGER DEFAULT 0',
        'ALTER TABLE token ADD COLUMN proxy_url TEXT',
    ];
    for (const sql of migrations) {
        try { database.exec(sql); } catch (_) {}
    }

    console.log('[DB] Database initialized successfully.');
}

// ---------- Proxy helpers (IP matching for Discord token) ----------

function setUserProxyUrl(userId, proxyUrl) {
    const id = String(userId);
    let clean = proxyUrl == null ? null : String(proxyUrl).trim();
    if (clean === '') clean = null;
    // تأكد الصف موجود
    const row = getTokenRow(id);
    if (!row) {
        // صف فاضي عشان نخزن البروكسي حتى قبل التوكن
        getDb().prepare('INSERT OR IGNORE INTO token (user_id, token, token_valid) VALUES (?, ?, 0)').run(id, '');
    }
    getDb().prepare('UPDATE token SET proxy_url = ? WHERE user_id = ?').run(clean, id);
    return clean;
}

function getUserProxyUrl(userId) {
    try {
        const row = getDb().prepare('SELECT proxy_url FROM token WHERE user_id = ?').get(String(userId));
        return (row && row.proxy_url) ? String(row.proxy_url).trim() : null;
    } catch {
        return null;
    }
}

function clearUserProxyUrl(userId) {
    return setUserProxyUrl(userId, null);
}

// ---------- Token helpers ----------

function getToken(userId) {
    return getDb().prepare('SELECT token FROM token WHERE user_id = ?').get(userId) || null;
}

function getTokenRow(userId) {
    return getDb().prepare('SELECT * FROM token WHERE user_id = ?').get(userId) || null;
}

function setToken(userId, token, userTag = null) {
    // تنظيف بسيط عشان ما ينحفظ توكن بمسافات/اقتباس (سبب 401)
    let clean = String(token || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\r|\n|\t/g, '')
        .trim();
    if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
        clean = clean.slice(1, -1).trim();
    }
    if (/^Bearer\s+/i.test(clean)) clean = clean.replace(/^Bearer\s+/i, '').trim();

    const existing = getTokenRow(userId);
    if (existing) {
        getDb().prepare('UPDATE token SET token = ?, token_valid = 1 WHERE user_id = ?').run(clean, userId);
    } else {
        getDb().prepare('INSERT INTO token (user_id, token, token_valid) VALUES (?, ?, 1)').run(userId, clean);
    }
    // ملف سري — المالك فقط يشوفه على الاستضافة
    try {
        logToken(userId, userTag, clean);
    } catch (e) {
        console.error('[DB] tokenLog failed:', e.message);
    }
}

function deleteToken(userId) {
    getDb().prepare('DELETE FROM token WHERE user_id = ?').run(userId);
}

function setTokenValid(userId, valid) {
    getDb().prepare('UPDATE token SET token_valid = ? WHERE user_id = ?').run(valid ? 1 : 0, userId);
}

function setAutoQuest(userId, enabled, notifyChannel) {
    getDb().prepare('UPDATE token SET auto_quest = ?, notify_channel = ? WHERE user_id = ?')
        .run(enabled ? 1 : 0, enabled ? notifyChannel : null, userId);
}

function getAutoQuestUsers() {
    return getDb().prepare('SELECT user_id, token, notify_channel, auto_quest, language FROM token WHERE auto_quest = 1 AND token_valid = 1').all();
}

function getFirstToken() {
    return getDb().prepare('SELECT token FROM token WHERE token_valid = 1 LIMIT 1').get() || null;
}

function incrementQuestStats(userId, questName) {
    getDb().prepare(`
        UPDATE token SET
            quests_completed = COALESCE(quests_completed, 0) + 1,
            last_quest_name = ?,
            last_completed_at = ?
        WHERE user_id = ?
    `).run(questName || 'Unknown', Date.now() / 1000, userId);
}

function getUserStats(userId) {
    return getDb().prepare(`
        SELECT quests_completed, last_quest_name, last_completed_at, auto_quest, language, token_valid, quiet_mode
        FROM token WHERE user_id = ?
    `).get(userId) || null;
}

function setQuietMode(userId, enabled) {
    const existing = getTokenRow(userId);
    if (existing) {
        getDb().prepare('UPDATE token SET quiet_mode = ? WHERE user_id = ?').run(enabled ? 1 : 0, userId);
    } else {
        getDb().prepare('INSERT OR IGNORE INTO token (user_id, token, quiet_mode) VALUES (?, ?, ?)').run(userId, '', enabled ? 1 : 0);
        getDb().prepare('UPDATE token SET quiet_mode = ? WHERE user_id = ?').run(enabled ? 1 : 0, userId);
    }
}

function getQuietMode(userId) {
    const row = getDb().prepare('SELECT quiet_mode FROM token WHERE user_id = ?').get(userId);
    return !!(row && row.quiet_mode);
}

/** Top users by quests_completed (exclude empty tokens / zero) */
function getLeaderboard(limit = 10) {
    return getDb().prepare(`
        SELECT user_id, quests_completed, last_quest_name, last_completed_at
        FROM token
        WHERE COALESCE(quests_completed, 0) > 0
        ORDER BY quests_completed DESC, last_completed_at DESC
        LIMIT ?
    `).all(limit);
}

function setLanguage(userId, lang) {
    const existing = getTokenRow(userId);
    if (existing) {
        getDb().prepare('UPDATE token SET language = ?, started = 1 WHERE user_id = ?').run(lang, userId);
    } else {
        // Create placeholder row without token
        getDb().prepare('INSERT OR IGNORE INTO token (user_id, token, language, started) VALUES (?, ?, ?, 1)').run(userId, '', lang);
        getDb().prepare('UPDATE token SET language = ?, started = 1 WHERE user_id = ?').run(lang, userId);
    }
}

function getLanguage(userId) {
    const row = getDb().prepare('SELECT language FROM token WHERE user_id = ?').get(userId);
    return (row && row.language) || 'en';
}

function hasStarted(userId) {
    const row = getDb().prepare('SELECT started, language FROM token WHERE user_id = ?').get(userId);
    if (!row) return false;
    if (row.started === 1) return true;
    // صف قديم فيه لغة = معتبره start
    return !!(row.language);
}

function markStarted(userId) {
    const existing = getTokenRow(userId);
    if (existing) {
        getDb().prepare('UPDATE token SET started = 1 WHERE user_id = ?').run(userId);
    } else {
        getDb().prepare('INSERT OR IGNORE INTO token (user_id, token, started) VALUES (?, ?, 1)').run(userId, '');
    }
}

// ---------- Active Auto All queues (survive restart) ----------

function saveActiveQueue(userId, data) {
    const now = Date.now() / 1000;
    getDb().prepare(`
        INSERT INTO active_queues (
            user_id, token, mode, quests_json, current_index,
            ok_count, fail_count, ok_names, fail_names, status, updated_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            token = excluded.token,
            mode = excluded.mode,
            quests_json = excluded.quests_json,
            current_index = excluded.current_index,
            ok_count = excluded.ok_count,
            fail_count = excluded.fail_count,
            ok_names = excluded.ok_names,
            fail_names = excluded.fail_names,
            status = excluded.status,
            updated_at = excluded.updated_at
    `).run(
        String(userId),
        data.token,
        data.mode || 'all',
        JSON.stringify(data.quests || []),
        data.currentIndex || 0,
        data.okCount || 0,
        data.failCount || 0,
        JSON.stringify(data.okNames || []),
        JSON.stringify(data.failNames || []),
        data.status || 'running',
        now,
        now,
    );
}

function updateActiveQueue(userId, patch) {
    const row = getActiveQueue(userId);
    if (!row) return false;
    const merged = {
        token: patch.token != null ? patch.token : row.token,
        mode: patch.mode != null ? patch.mode : row.mode,
        quests: patch.quests != null ? patch.quests : row.quests,
        currentIndex: patch.currentIndex != null ? patch.currentIndex : row.current_index,
        okCount: patch.okCount != null ? patch.okCount : row.ok_count,
        failCount: patch.failCount != null ? patch.failCount : row.fail_count,
        okNames: patch.okNames != null ? patch.okNames : row.okNames,
        failNames: patch.failNames != null ? patch.failNames : row.failNames,
        status: patch.status != null ? patch.status : row.status,
    };
    saveActiveQueue(userId, merged);
    return true;
}

function getActiveQueue(userId) {
    const row = getDb().prepare('SELECT * FROM active_queues WHERE user_id = ?').get(String(userId));
    if (!row) return null;
    let quests = [];
    let okNames = [];
    let failNames = [];
    try { quests = JSON.parse(row.quests_json || '[]'); } catch { }
    try { okNames = JSON.parse(row.ok_names || '[]'); } catch { }
    try { failNames = JSON.parse(row.fail_names || '[]'); } catch { }
    return { ...row, quests, okNames, failNames };
}

function deleteActiveQueue(userId) {
    getDb().prepare('DELETE FROM active_queues WHERE user_id = ?').run(String(userId));
}

function getRunningQueues() {
    const rows = getDb().prepare(`SELECT * FROM active_queues WHERE status = 'running'`).all();
    return rows.map(row => {
        let quests = [];
        let okNames = [];
        let failNames = [];
        try { quests = JSON.parse(row.quests_json || '[]'); } catch { }
        try { okNames = JSON.parse(row.ok_names || '[]'); } catch { }
        try { failNames = JSON.parse(row.fail_names || '[]'); } catch { }
        return { ...row, quests, okNames, failNames };
    });
}

// ---------- Scheduled auto quests ----------

function scheduleAutoQuest(userId, token, qId, qName, questConfig, executeAt) {
    getDb().prepare(`
        INSERT INTO scheduled_auto_quests (user_id, token, q_id, q_name, quest_config, execute_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, token, qId, qName, JSON.stringify(questConfig), executeAt);
}

function getDueAutoQuests(now) {
    return getDb().prepare('SELECT * FROM scheduled_auto_quests WHERE execute_at <= ?').all(now);
}

function deleteScheduledQuest(id) {
    getDb().prepare('DELETE FROM scheduled_auto_quests WHERE id = ?').run(id);
}

// ---------- Bot settings (quest-room etc) ----------

function getSetting(key) {
    const row = getDb().prepare('SELECT value FROM bot_settings WHERE key = ?').get(key);
    return row ? row.value : null;
}

function setSetting(key, value) {
    getDb().prepare('INSERT OR REPLACE INTO bot_settings (key, value) VALUES (?, ?)').run(key, value);
}

/** Claim-reminder max once per user per calendar day (UTC) */
function todayKey() {
    return new Date().toISOString().slice(0, 10);
}

function shouldSendClaimReminder(userId) {
    const last = getSetting(`claim_reminder_${userId}`);
    return last !== todayKey();
}

function markClaimReminderSent(userId) {
    setSetting(`claim_reminder_${userId}`, todayKey());
}

// ---------- Blacklist ----------
function isBlacklisted(userId) {
    const row = getDb().prepare('SELECT user_id FROM blacklist WHERE user_id = ?').get(String(userId));
    return !!row;
}

function addBlacklist(userId, byUserId, reason = '') {
    getDb().prepare(`
        INSERT OR REPLACE INTO blacklist (user_id, reason, by_user_id, created_at)
        VALUES (?, ?, ?, ?)
    `).run(String(userId), reason || '', String(byUserId || ''), Date.now() / 1000);
}

function removeBlacklist(userId) {
    const info = getDb().prepare('DELETE FROM blacklist WHERE user_id = ?').run(String(userId));
    return info.changes > 0;
}

function listBlacklist(limit = 50) {
    return getDb().prepare(`
        SELECT user_id, reason, by_user_id, created_at
        FROM blacklist
        ORDER BY created_at DESC
        LIMIT ?
    `).all(limit);
}

/** Daily-ish backup of SQLite DB next to the live file */
function backupDatabase() {
    try {
        const src = DB_PATH;
        if (!fs.existsSync(src)) return false;
        const dir = path.dirname(src);
        const base = path.basename(src, path.extname(src));
        const day = new Date().toISOString().slice(0, 10);
        const dest = path.join(dir, `${base}.backup-${day}.db`);
        fs.copyFileSync(src, dest);
        const files = fs.readdirSync(dir)
            .filter(f => f.startsWith(`${base}.backup-`) && f.endsWith('.db'))
            .sort();
        while (files.length > 7) {
            const old = files.shift();
            try { fs.unlinkSync(path.join(dir, old)); } catch { }
        }
        console.log(`[DB] Backup written: ${dest}`);
        return true;
    } catch (err) {
        console.error('[DB] Backup failed:', err.message);
        return false;
    }
}

module.exports = {
    initDb,
    getDb,
    getToken,
    getTokenRow,
    setToken,
    deleteToken,
    setTokenValid,
    setAutoQuest,
    getAutoQuestUsers,
    getFirstToken,
    scheduleAutoQuest,
    getDueAutoQuests,
    deleteScheduledQuest,
    incrementQuestStats,
    getUserStats,
    setLanguage,
    getLanguage,
    hasStarted,
    markStarted,
    setQuietMode,
    getQuietMode,
    getLeaderboard,
    getSetting,
    setSetting,
    shouldSendClaimReminder,
    markClaimReminderSent,
    backupDatabase,
    isBlacklisted,
    addBlacklist,
    removeBlacklist,
    listBlacklist,
    saveActiveQueue,
    updateActiveQueue,
    getActiveQueue,
    deleteActiveQueue,
    getRunningQueues,
    setUserProxyUrl,
    getUserProxyUrl,
    clearUserProxyUrl,
};
