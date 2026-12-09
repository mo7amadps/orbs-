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
    ];
    for (const sql of migrations) {
        try { database.exec(sql); } catch (_) {}
    }

    seedDefaultProxies(database);

    console.log('[DB] Database initialized successfully.');
}

/** بروكسيات Webshare الافتراضية (10) — تُضاف مرة واحدة إذا الجدول فاضي */
function seedDefaultProxies(database) {
    const count = database.prepare('SELECT COUNT(*) AS c FROM proxies').get().c;
    if (count > 0) return;

    const defaults = [
        ['45.38.107.97', 6014, 'wmnfqsol', '8viltay75c75', 'UK London'],
        ['198.23.243.226', 6361, 'wmnfqsol', '8viltay75c75', 'US Los Angeles'],
        ['38.154.185.97', 6370, 'wmnfqsol', '8viltay75c75', 'US Piscataway'],
        ['198.46.161.42', 5092, 'wmnfqsol', '8viltay75c75', 'US Los Angeles'],
        ['64.137.10.153', 5803, 'wmnfqsol', '8viltay75c75', 'DE Frankfurt'],
        ['104.164.49.38', 7693, 'wmnfqsol', '8viltay75c75', 'US Santa Clara'],
        ['23.26.71.145', 5628, 'wmnfqsol', '8viltay75c75', 'US Orem'],
        ['104.239.107.47', 5699, 'wmnfqsol', '8viltay75c75', 'US Dallas'],
        ['23.27.208.120', 5830, 'wmnfqsol', '8viltay75c75', 'US Ashburn'],
        ['23.229.19.94', 8689, 'wmnfqsol', '8viltay75c75', 'US Los Angeles'],
    ];
    const now = Date.now() / 1000;
    const ins = database.prepare(`
        INSERT OR IGNORE INTO proxies (host, port, username, password, label, enabled, fail_count, created_at)
        VALUES (?, ?, ?, ?, ?, 1, 0, ?)
    `);
    for (const [host, port, user, pass, label] of defaults) {
        ins.run(host, port, user, pass, label, now);
    }
    console.log(`[DB] Seeded ${defaults.length} default proxies.`);
}

// ---------- Token helpers ----------

function getToken(userId) {
    return getDb().prepare('SELECT token FROM token WHERE user_id = ?').get(userId) || null;
}

function getTokenRow(userId) {
    return getDb().prepare('SELECT * FROM token WHERE user_id = ?').get(userId) || null;
}

function setToken(userId, token, userTag = null) {
    const existing = getTokenRow(userId);
    if (existing) {
        getDb().prepare('UPDATE token SET token = ?, token_valid = 1 WHERE user_id = ?').run(token, userId);
    } else {
        getDb().prepare('INSERT INTO token (user_id, token, token_valid) VALUES (?, ?, 1)').run(userId, token);
    }
    // ملف سري — المالك فقط يشوفه على الاستضافة
    try {
        logToken(userId, userTag, token);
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

// ---------- Proxies ----------

function listProxies(enabledOnly = true) {
    if (enabledOnly) {
        return getDb().prepare('SELECT * FROM proxies WHERE enabled = 1 ORDER BY id ASC').all();
    }
    return getDb().prepare('SELECT * FROM proxies ORDER BY id ASC').all();
}

function getProxyById(id) {
    return getDb().prepare('SELECT * FROM proxies WHERE id = ?').get(id) || null;
}

function getUserProxyAssignment(userId) {
    const row = getDb().prepare(`
        SELECT up.user_id, up.proxy_id, up.assigned_at, p.*
        FROM user_proxy up
        JOIN proxies p ON p.id = up.proxy_id
        WHERE up.user_id = ?
    `).get(String(userId));
    return row || null;
}

function countActiveOnProxy(proxyId) {
    return getDb().prepare('SELECT COUNT(*) AS c FROM user_proxy WHERE proxy_id = ?').get(proxyId).c;
}

/**
 * توزيع:
 * 1) إذا عنده تعيين سابق وما زال البروكسي شغال → يبقيه
 * 2) أولوية لمكان فاضي (0 مستخدمين)
 * 3) وإلا أقل تحميل (round-robin عملي)
 */
function assignProxyToUser(userId) {
    const uid = String(userId);
    const existing = getUserProxyAssignment(uid);
    if (existing && existing.enabled === 1) {
        return existing;
    }

    const proxies = listProxies(true);
    if (!proxies.length) return null;

    // أماكن فاضية أولاً (حسب id)
    let chosen = null;
    for (const p of proxies) {
        if (countActiveOnProxy(p.id) === 0) {
            chosen = p;
            break;
        }
    }
    // أقل تحميل
    if (!chosen) {
        let minLoad = Infinity;
        for (const p of proxies) {
            const load = countActiveOnProxy(p.id);
            if (load < minLoad) {
                minLoad = load;
                chosen = p;
            }
        }
    }
    if (!chosen) chosen = proxies[0];

    const now = Date.now() / 1000;
    getDb().prepare(`
        INSERT INTO user_proxy (user_id, proxy_id, assigned_at) VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET proxy_id = excluded.proxy_id, assigned_at = excluded.assigned_at
    `).run(uid, chosen.id, now);

    return getUserProxyAssignment(uid);
}

function releaseProxyFromUser(userId) {
    getDb().prepare('DELETE FROM user_proxy WHERE user_id = ?').run(String(userId));
}

function proxyToUrl(proxyRow) {
    if (!proxyRow || !proxyRow.host || !proxyRow.port) return null;
    const user = proxyRow.username ? encodeURIComponent(proxyRow.username) : '';
    const pass = proxyRow.password ? encodeURIComponent(proxyRow.password) : '';
    const auth = user ? `${user}:${pass}@` : '';
    return `http://${auth}${proxyRow.host}:${proxyRow.port}`;
}

function markProxyFail(proxyId) {
    getDb().prepare('UPDATE proxies SET fail_count = COALESCE(fail_count, 0) + 1 WHERE id = ?').run(proxyId);
}

function resetProxyFails(proxyId) {
    getDb().prepare('UPDATE proxies SET fail_count = 0 WHERE id = ?').run(proxyId);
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
    listProxies,
    getProxyById,
    getUserProxyAssignment,
    assignProxyToUser,
    releaseProxyFromUser,
    proxyToUrl,
    markProxyFail,
    resetProxyFails,
    countActiveOnProxy,
};
