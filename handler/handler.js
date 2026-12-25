/*
╔══════════════════════════════════════════════════════════════════════╗
║                                                                      ║
║                              row                              ║
║                                                                      ║
║                     © row — All Rights Reserved              ║
║                                                                      ║
║              This project is protected by row.               ║
║              Do not remove or modify this copyright notice.         ║
║                                                                      ║
╚══════════════════════════════════════════════════════════════════════╝
*/
// handler.js - Quest execution engine

const fetch = require('node-fetch');
const { getHeaders, sanitizeToken, resetFingerprint, rotateSessionIds } = require('../utils/headers');
const { EMOJIES } = require('../utils/emojis');
const {
    incrementQuestStats, getQuietMode, getLanguage,
    shouldSendClaimReminder, markClaimReminderSent,
} = require('../database/db');
const { t } = require('../utils/i18n');
const { isManualTaskName, getManualRequirement } = require('../utils/questCard');

const CLAIM_REMINDER_MS = 3 * 60 * 1000; // 3 دقائق

// Map: `${userId}_${qId}` => { cancelled: bool }
const runningTasks = new Map();

// المستخدم الحالي للمهمة (MAX_CONCURRENT=1 فيسمح بمتغير عام للبروكسي)
let activeQuestUserId = null;

// ─── Rate-limit safe concurrency (Discord tightened quest routes in 2026) ───
// مهمة واحدة فقط على مستوى السيرفر — أقل 429 بعد عدة مهام متتالية
const MAX_CONCURRENT = 1;
let activeRuns = 0;
const slotWaiters = []; // { priority, resolve }

// طابور طلبات عالمي — يمنع burst من عدة حسابات على نفس الـ IP (Railway)
// فاصل بشري متغير قليلاً بين الطلبات
const MIN_GAP_MS = 3200;
let lastApiCallAt = 0;
let apiChain = Promise.resolve();

// بعد أي 429 على توكن: هدوء إجباري لهذا التوكن
const tokenCooldownUntil = new Map(); // tokenHash -> timestamp

function tokenKey(token) {
    if (!token || typeof token !== 'string') return 'unknown';
    return token.slice(0, 12) + token.slice(-6);
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function jitter(ms, pct = 0.25) {
    const j = ms * pct * (Math.random() * 2 - 1);
    return Math.max(200, Math.floor(ms + j));
}

/**
 * تأخير بأسلوب بشري أكثر:
 * - jitter أعلى
 * - أحياناً توقف إضافي (كأنه راح يروح أو طفى الشاشة أو فتح تبويب ثاني)
 * - تباين طبيعي بين الطلبات
 */
function humanDelay(baseMs, options = {}) {
    const {
        pct = 0.35,                 // تباين أعلى من الـ jitter العادي
        distractionChance = 0.14,   // احتمال توقف بشري إضافي
        distractionMin = 12000,     // أقل توقف إضافي (12 ثانية)
        distractionMax = 55000,     // أعلى توقف إضافي (~55 ثانية)
        minMs = 800,
    } = options;

    let ms = jitter(baseMs, pct);

    // توقف بشري عشوائي (محاكاة انشغال المستخدم)
    if (Math.random() < distractionChance) {
        const extra = distractionMin + Math.random() * (distractionMax - distractionMin);
        ms += Math.floor(extra);
    }

    // تباين صغير إضافي عشان ما تكون الفترات متشابهة
    ms += Math.floor((Math.random() - 0.5) * 4000);

    return Math.max(minMs, Math.floor(ms));
}

async function waitTokenCooldown(token) {
    const key = tokenKey(token);
    const until = tokenCooldownUntil.get(key) || 0;
    const wait = until - Date.now();
    if (wait > 0) await sleep(wait);
}

function setTokenCooldown(token, sec) {
    const key = tokenKey(token);
    // يسمح بهدوء أطول بعد 429 (حتى 10 دقائق)
    const until = Date.now() + Math.min(Math.max(sec, 5), 600) * 1000;
    const prev = tokenCooldownUntil.get(key) || 0;
    if (until > prev) tokenCooldownUntil.set(key, until);
}

/** كل طلبات الـ quest API تمر من هنا — spacing + cooldown + retry */
function enqueueApi(fn) {
    const run = apiChain.then(async () => {
        // فاصل بشري متغير بين الطلبات (بدل رقم ثابت)
        const needed = jitter(MIN_GAP_MS, 0.35);
        const gap = needed - (Date.now() - lastApiCallAt);
        if (gap > 0) await sleep(gap);
        lastApiCallAt = Date.now();
        return fn();
    });
    // لا تكسّر السلسلة لو فشل طلب
    apiChain = run.catch(() => {});
    return run;
}

function acquireRunSlot(isVip) {
    return new Promise((resolve) => {
        const priority = isVip ? 1 : 0;
        const tryGo = () => {
            if (activeRuns < MAX_CONCURRENT) {
                activeRuns++;
                resolve();
                return true;
            }
            return false;
        };
        if (tryGo()) return;
        slotWaiters.push({ priority, resolve });
        slotWaiters.sort((a, b) => b.priority - a.priority);
    });
}

function releaseRunSlot() {
    activeRuns = Math.max(0, activeRuns - 1);
    while (slotWaiters.length && activeRuns < MAX_CONCURRENT) {
        const next = slotWaiters.shift();
        activeRuns++;
        next.resolve();
    }
}

/** Accent colors by quest task type (Discord integer color) */
const TASK_COLORS = {
    WATCH_VIDEO: 0x57F287,           // green
    WATCH_VIDEO_ON_MOBILE: 0x57F287,
    PLAY_ON_DESKTOP: 0x5865F2,       // blurple
    PLAY_ON_XBOX: 0x107C10,
    PLAY_ON_PLAYSTATION: 0x003087,
    PLAY_ACTIVITY: 0xEB459E,         // fuchsia
    STREAM_ON_DESKTOP: 0xED4245,     // red
    DEFAULT: 0xFEE75C,               // yellow
};

function stopQuestTask(userId, qId) {
    const key = `${userId}_${qId}`;
    const ctrl = runningTasks.get(key);
    if (ctrl) {
        ctrl.cancelled = true;
        runningTasks.delete(key);
        return true;
    }
    return false;
}

// ─── Detect task name from tasks object ───────────────────────────────────────
function detectTaskName(tasks) {
    const TASK_PRIORITY = [
        'WATCH_VIDEO',
        'WATCH_VIDEO_ON_MOBILE',
        'PLAY_ON_DESKTOP',
        'STREAM_ON_DESKTOP',
        'PLAY_ACTIVITY',
        'PLAY_ON_XBOX',
        'PLAY_ON_PLAYSTATION',
    ];
    return TASK_PRIORITY.find(t => t in tasks) || Object.keys(tasks)[0] || null;
}

function isPlayTask(taskName) {
    return typeof taskName === 'string' && (taskName === 'PLAY_ON_DESKTOP' || taskName.startsWith('PLAY_ON_'));
}

function isStreamTask(taskName) {
    return taskName === 'STREAM_ON_DESKTOP' || (typeof taskName === 'string' && taskName.startsWith('STREAM_'));
}

/**
 * Extract application ID from quest config.
 * Discord moved it in July 2026 from config.application.id
 * to config.taskConfigV2.tasks.<TASK>.applications[0].id
 * Support both old and new structures + common variants.
 */
function getApplicationId(questConfig, taskName = null) {
    if (!questConfig || typeof questConfig !== 'object') return null;

    // Old path (pre-July 2026)
    const oldId = questConfig.application?.id || questConfig.application_id;
    if (oldId) return String(oldId);

    // New path: taskConfigV2 / task_config_v2 / task_config
    const taskConfig =
        questConfig.task_config ||
        questConfig.task_config_v2 ||
        questConfig.taskConfigV2 ||
        questConfig.taskConfig ||
        {};
    const tasks = taskConfig.tasks || {};

    // Prefer the specific task if provided
    const candidates = [];
    if (taskName && tasks[taskName]) candidates.push(tasks[taskName]);
    // Otherwise scan all tasks (priority order helps)
    const priority = [
        'PLAY_ON_DESKTOP',
        'PLAY_ON_DESKTOP_V2',
        'PLAY_ON_XBOX',
        'PLAY_ON_PLAYSTATION',
        'STREAM_ON_DESKTOP',
        'PLAY_ACTIVITY',
    ];
    for (const key of priority) {
        if (tasks[key] && !candidates.includes(tasks[key])) candidates.push(tasks[key]);
    }
    // Any remaining tasks
    for (const t of Object.values(tasks)) {
        if (!candidates.includes(t)) candidates.push(t);
    }

    for (const task of candidates) {
        // applications can be array or single object
        const apps = task.applications || task.application || [];
        const list = Array.isArray(apps) ? apps : [apps];
        for (const app of list) {
            if (app && (app.id || app.application_id)) {
                return String(app.id || app.application_id);
            }
        }
        // Some payloads put id directly on the task
        if (task.application_id) return String(task.application_id);
        if (task.id && typeof task.id === 'string' && /^\d+$/.test(task.id)) return task.id;
    }

    // Last resort: top-level applications array
    const topApps = questConfig.applications || [];
    if (Array.isArray(topApps) && topApps[0]?.id) return String(topApps[0].id);

    return null;
}

/** Visual progress bar e.g. ████████░░ 80% */
function progressBar(percent, width = 12) {
    const p = Math.max(0, Math.min(100, Math.floor(percent)));
    const filled = Math.round((p / 100) * width);
    const empty = width - filled;
    return '█'.repeat(filled) + '░'.repeat(empty) + ` ${p}%`;
}

function formatEta(secondsLeft) {
    if (secondsLeft == null || secondsLeft < 0) return null;
    const s = Math.ceil(secondsLeft);
    if (s < 60) return `~${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `~${m}m ${rem}s` : `~${m}m`;
}

// ─── Classic progress message (stable, no Components V2) ─────────────────────
function buildProgressComponents(title, lines, opts = {}) {
    const last10 = lines.slice(-10).join('\n');
    const parts = [];
    if (typeof opts.percent === 'number') {
        let bar = `\`${progressBar(opts.percent)}\``;
        if (opts.eta) bar += `  ⏱ ${opts.eta}`;
        parts.push(bar);
    }
    if (last10) parts.push('```\n' + last10 + '\n```');
    const body = parts.join('\n');
    const content = `**${title}**\n${body}`.slice(0, 2000);

    const rowComponents = [];
    if (opts.claimUrl) {
        rowComponents.push({
            type: 2,
            style: 5,
            label: opts.claimLabel || 'Claim Reward',
            url: opts.claimUrl,
            emoji: { name: '🎁' },
        });
    }
    if (opts.showStop) {
        rowComponents.push({
            type: 2,
            style: 4, // Danger
            custom_id: 'quest_stop',
            label: 'Stop / إيقاف',
            emoji: { name: '⏹️' },
        });
    }

    const payload = { content };
    if (rowComponents.length) {
        payload.components = [{ type: 1, components: rowComponents.slice(0, 5) }];
    } else {
        payload.components = [];
    }
    return payload;
}

async function safeEdit(dmMessage, payload) {
    try {
        await dmMessage.edit(payload);
    } catch (err) {
        console.error('[Handler] edit failed:', err.message);
    }
}

/**
 * Fetch آمن ضد Rate Limit:
 * - طابور عالمي (spacing)
 * - cooldown لكل توكن بعد 429
 * - يحترم retry_after + X-RateLimit-Scope
 * - retries قليلة عشان ما نضاعف الـ 429 (كل 429 يحسب invalid request)
 */
async function fetchWithRetry(url, options = {}, { retries = 2, baseDelay = 2000, maxWait = 120, token = null, userId = null } = {}) {
    let lastErr = null;
    const authToken = token || (options.headers && (options.headers.Authorization || options.headers.authorization)) || null;

    // بروكسي: طلبات Discord تطلع من IP سكني بدل Railway → يقلل طرد الجلسة 401
    let agent = null;
    try {
        const { getFetchAgent } = require('../utils/proxy');
        agent = getFetchAgent(userId || activeQuestUserId);
    } catch { }

    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            if (authToken) await waitTokenCooldown(authToken);

            const opts = agent ? { ...options, agent } : options;
            const resp = await enqueueApi(() => fetch(url, opts));

            if (resp.status === 429) {
                let waitSec = 15 * Math.pow(2, attempt);
                let isGlobal = false;
                try {
                    const body = await resp.clone().json().catch(() => null);
                    if (body) {
                        if (body.retry_after != null) waitSec = Number(body.retry_after);
                        if (body.global === true) isGlobal = true;
                    }
                } catch { }
                const headerRetry = resp.headers.get('retry-after');
                if (headerRetry) {
                    const p = Number(headerRetry);
                    if (!Number.isNaN(p) && p > 0) waitSec = p;
                }
                const scope = (resp.headers.get('x-ratelimit-scope') || '').toLowerCase();
                if (scope === 'global') isGlobal = true;

                // هامش أمان أكبر — ما نرجع مباشرة على الحد
                waitSec = Math.min(Math.max(waitSec * 1.35 + Math.random() * 5, 8), maxWait);

                if (authToken) setTokenCooldown(authToken, waitSec + 15);
                // global → هدوء لكل التوكنات شوي
                if (isGlobal) {
                    for (const [k] of tokenCooldownUntil) {
                        const u = Date.now() + waitSec * 1000;
                        if ((tokenCooldownUntil.get(k) || 0) < u) tokenCooldownUntil.set(k, u);
                    }
                }

                console.warn(`[API] 429 ${isGlobal ? 'GLOBAL' : scope || 'user'} wait ${waitSec.toFixed(1)}s · ${url.slice(-40)}`);
                await sleep(waitSec * 1000);
                lastErr = new Error(`HTTP 429 (waited ${waitSec.toFixed(1)}s)`);
                continue;
            }

            if (resp.status >= 500) {
                const wait = Math.min(baseDelay * Math.pow(2, attempt), maxWait * 1000);
                await sleep(wait);
                lastErr = new Error(`HTTP ${resp.status}`);
                continue;
            }

            return resp;
        } catch (err) {
            lastErr = err;
            if (attempt < retries) await sleep(baseDelay * Math.pow(2, attempt));
        }
    }
    throw lastErr || new Error('fetch failed');
}

function claimOpts(qId, lang, color) {
    return {
        percent: 100,
        color: color || TASK_COLORS.DEFAULT,
        claimUrl: `https://discord.com/quests/${qId}`,
        claimLabel: t(lang, 'claim_btn') || 'Claim Reward',
    };
}

// ─── Video Quest ───────────────────────────────────────────────────────────────
async function handleVideoQuest({ dmMessage, headers, qId, qName, secondsNeeded, ctrl, lang = 'en', quiet = false, token = null }) {
    const startTime = Date.now();
    let secondsDone = 0;
    let reportedTs = 0; // آخر timestamp أبلغناه (أسلوب بشري: أحياناً يتأخر شوي)
    const progressLines = [];
    let completed = false;
    let beatCount = 0;
    const color = TASK_COLORS.WATCH_VIDEO;

    // تأخير أولي بشري قبل أول تقرير (كأن الشخص فتح الفيديو وبدأ يشوف)
    await sleep(humanDelay(3500, { pct: 0.4, distractionChance: 0.05, distractionMin: 1000, distractionMax: 6000, minMs: 1500 }));

    if (!quiet) {
        await safeEdit(dmMessage, buildProgressComponents(qName, [t(lang, 'quest_starting') || 'Starting...'], { color, showStop: true }));
    }

    const maxMs = (secondsNeeded * 1000) + (8 * 60 * 1000);
    while (!completed && secondsDone < secondsNeeded) {
        if (ctrl.cancelled) {
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_stopped') || 'Quest Stopped', [t(lang, 'quest_stopped_by_user') || 'Stopped by user.'], { color }));
            return false;
        }
        if (Date.now() - startTime > maxMs) {
            progressLines.push('[TIMEOUT] stopped to avoid hang');
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        // فاصل بشري متغير (~32-55s + أحياناً توقف أطول)
        const waitMs = humanDelay(42000, {
            pct: 0.38,
            distractionChance: 0.16,
            distractionMin: 10000,
            distractionMax: 48000,
            minMs: 18000,
        });
        await sleep(waitMs);

        if (ctrl.cancelled) {
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_stopped') || 'Quest Stopped', [t(lang, 'quest_stopped_by_user') || 'Stopped by user.'], { color }));
            return false;
        }

        // أحياناً نتخطى تقرير واحد (كأنه الشخص طفى الشاشة أو راح يروح) — يقلل نمط الطلبات المنتظم
        if (Math.random() < 0.08 && reportedTs > 0 && (Date.now() - startTime) / 1000 < secondsNeeded * 0.9) {
            continue;
        }

        // كل بضعة طلبات: نحدّث الـ headers (client_app_state / referer) بدون تغيير بصمة الجلسة
        beatCount++;
        if (token && beatCount % 3 === 0) {
            try {
                const fresh = getHeaders(token);
                Object.keys(headers).forEach(k => delete headers[k]);
                Object.assign(headers, fresh);
            } catch { }
        }

        const elapsed = (Date.now() - startTime) / 1000;
        // أسلوب بشري: أحياناً نبلغ بتقدم أقل شوي (كأنه تأخر في التقرير) ثم نلحق
        let lag = 0;
        if (Math.random() < 0.35 && elapsed > 20) {
            lag = 3 + Math.random() * 12; // يتأخر 3-15 ثانية أحياناً
        }
        let timestamp = Math.min(secondsNeeded, Math.max(reportedTs + 1, elapsed - lag));
        // ما نرجع للخلف أبداً
        timestamp = Math.max(timestamp, reportedTs);
        timestamp = Math.min(secondsNeeded, timestamp);

        let resp;
        try {
            resp = await fetchWithRetry(`https://discord.com/api/v9/quests/${qId}/video-progress`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ timestamp: Math.floor(timestamp) }),
            }, { retries: 2, baseDelay: 3000, maxWait: 90 });
        } catch (err) {
            progressLines.push(`[WAIT] ${err.message.slice(0, 60)}`);
            if (!quiet) await safeEdit(dmMessage, buildProgressComponents(qName, progressLines, { color, showStop: true }));
            await sleep(humanDelay(22000, { pct: 0.3, distractionChance: 0.1 }));
            continue;
        }

        if (resp.status === 429) {
            progressLines.push('[RATE LIMIT] waiting then continue...');
            if (!quiet) await safeEdit(dmMessage, buildProgressComponents(qName, progressLines, { color, showStop: true }));
            await sleep(humanDelay(28000, { pct: 0.25, distractionChance: 0.08 }));
            continue;
        }

        if (resp.status !== 200) {
            const errText = await resp.text().catch(() => '');
            if (resp.status >= 500) {
                progressLines.push(`[TEMP] API ${resp.status}`);
                await sleep(humanDelay(16000, { pct: 0.3 }));
                continue;
            }
            progressLines.push(`[ERROR] API ${resp.status}: ${errText.slice(0, 80)}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        const data = await resp.json();
        completed = data.completed_at != null;
        reportedTs = timestamp;
        secondsDone = timestamp;

        const percent = Math.floor((secondsDone / secondsNeeded) * 100);
        const eta = formatEta(secondsNeeded - secondsDone);
        progressLines.push(`[PROGRESS] ${Math.floor(secondsDone)}/${secondsNeeded}s`);
        if (progressLines.length > 8) progressLines.splice(0, progressLines.length - 8);

        if (!quiet || completed) {
            await safeEdit(
                dmMessage,
                buildProgressComponents(
                    completed ? (t(lang, 'quest_completed_title') || 'Quest Completed!') : qName,
                    progressLines,
                    completed ? claimOpts(qId, lang, color) : { percent, eta, color, showStop: true }
                )
            );
        }
    }

    if (!completed) {
        await sleep(humanDelay(2500, { pct: 0.4, distractionChance: 0 }));
        try {
            await fetch(`https://discord.com/api/v9/quests/${qId}/video-progress`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ timestamp: secondsNeeded }),
            });
        } catch { }
    }

    progressLines.push('[DONE] 100%');
    progressLines.push(t(lang, 'quest_done_claim') || '✅ Done — claim your reward');
    await safeEdit(dmMessage, buildProgressComponents(
        t(lang, 'quest_completed_title') || 'Quest Completed!',
        progressLines,
        claimOpts(qId, lang, color)
    ));
    return true;
}

// ─── Play Quest ────────────────────────────────────────────────────────────────
async function handlePlayQuest({ dmMessage, headers, qId, qName, secondsNeeded, questConfig, speedMode = 'normal', ctrl, lang = 'en', quiet = false, taskName = null, token = null }) {
    // Support both old (config.application.id) and new (taskConfigV2.tasks.*.applications[0].id) paths
    const appId = getApplicationId(questConfig, taskName);
    const color = TASK_COLORS.PLAY_ON_DESKTOP;
    if (!appId) {
        await dmMessage.edit(buildProgressComponents(qName, [
            `${EMOJIES.error} Application ID missing`,
            'ديسكورد نقل مكان الـ Application ID (يوليو 2026).',
            'جرب حدث البوت أو أعد تشغيل الكويست.',
        ], { color }));
        return false;
    }

    // Play: heartbeat بأسلوب بشري — فترات متغيرة + توقفات عشوائية
    const baseInterval = speedMode === 'fast' ? 78000 : 95000;
    let secondsDone = 0;
    const progressLines = [];
    let uiCounter = 0;
    let beatCount = 0;
    const uiThrottle = speedMode === 'fast' ? 2 : 1;

    // تأخير أولي كأن الشخص فتح اللعبة
    await sleep(humanDelay(4000, { pct: 0.45, distractionChance: 0.08, distractionMin: 1500, distractionMax: 9000, minMs: 2000 }));

    if (!quiet) {
        await safeEdit(dmMessage, buildProgressComponents(qName, [t(lang, 'quest_starting') || 'Starting...'], { color, showStop: true }));
    }

    const startedAt = Date.now();
    const maxMs = (secondsNeeded * 1000) + (12 * 60 * 1000);
    let lastProgress = -1;
    let stuckBeats = 0;

    while (secondsDone < secondsNeeded) {
        if (ctrl.cancelled) {
            try {
                await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                    method: 'POST', headers,
                    body: JSON.stringify({ application_id: appId, terminal: true }),
                });
            } catch { }
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_stopped') || 'Quest Stopped', [t(lang, 'quest_stopped_by_user') || 'Stopped by user.'], { color }));
            return false;
        }
        if (Date.now() - startedAt > maxMs) {
            progressLines.push('[TIMEOUT] no finish — stopped to avoid hang');
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        // أحياناً نتخطى heartbeat واحد (محاكاة AFK قصير) بدون ما نوقف التقدم النهائي
        if (Math.random() < 0.07 && secondsDone > 30 && secondsDone < secondsNeeded * 0.85) {
            const skipWait = humanDelay(baseInterval * 0.6, { pct: 0.3, distractionChance: 0.2, minMs: 20000 });
            await sleep(skipWait);
            continue;
        }

        // تحديث headers كل بضعة heartbeats (client_app_state / referer)
        beatCount++;
        if (token && beatCount % 3 === 0) {
            try {
                const fresh = getHeaders(token);
                Object.keys(headers).forEach(k => delete headers[k]);
                Object.assign(headers, fresh);
            } catch { }
        }

        let resp;
        try {
            resp = await fetchWithRetry(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ application_id: appId, terminal: false }),
            }, { retries: 2, baseDelay: 3000 });
        } catch (err) {
            console.error(`[Handler] heartbeat fetch error: ${err.message}`);
            progressLines.push(`[ERROR] ${err.message.slice(0, 80)}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        if (resp.status !== 200) {
            progressLines.push(`[ERROR] heartbeat ${resp.status}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        const data = await resp.json();
        const prog = data?.progress || {};
        secondsDone = prog.PLAY_ON_DESKTOP?.value
            ?? prog.PLAY_ON_XBOX?.value
            ?? prog.PLAY_ON_PLAYSTATION?.value
            ?? Object.values(prog).find(p => p && typeof p.value === 'number')?.value
            ?? secondsDone
            ?? 0;
        if (secondsDone <= lastProgress) {
            stuckBeats++;
            if (stuckBeats >= 8) {
                progressLines.push('[STUCK] progress frozen — stop');
                await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
                return false;
            }
        } else {
            stuckBeats = 0;
            lastProgress = secondsDone;
        }

        const percent = Math.min(100, Math.floor((secondsDone / secondsNeeded) * 100));
        const eta = formatEta(secondsNeeded - secondsDone);
        uiCounter++;

        if (uiCounter >= uiThrottle || secondsDone >= secondsNeeded) {
            progressLines.push(`[PROGRESS] ${Math.floor(secondsDone)}/${secondsNeeded}s`);
            if (progressLines.length > 8) progressLines.splice(0, progressLines.length - 8);
            if (!quiet || secondsDone >= secondsNeeded) {
                await safeEdit(dmMessage, buildProgressComponents(qName, progressLines, { percent, eta, color, showStop: true }));
            }
            uiCounter = 0;
        }

        // فاصل بشري متغير بين الـ heartbeats
        const waitMs = humanDelay(baseInterval, {
            pct: speedMode === 'fast' ? 0.28 : 0.38,
            distractionChance: speedMode === 'fast' ? 0.10 : 0.15,
            distractionMin: 8000,
            distractionMax: speedMode === 'fast' ? 35000 : 50000,
            minMs: speedMode === 'fast' ? 45000 : 55000,
        });
        await sleep(waitMs);
    }

    try {
        await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
            method: 'POST', headers,
            body: JSON.stringify({ application_id: appId, terminal: true }),
        });
    } catch { }

    progressLines.push('[DONE] 100%');
    progressLines.push(t(lang, 'quest_done_claim') || '✅ Done — claim your reward');
    await safeEdit(dmMessage, buildProgressComponents(
        t(lang, 'quest_completed_title') || 'Quest Completed!',
        progressLines,
        claimOpts(qId, lang, color)
    ));
    return true;
}

// ─── Stream Quest ──────────────────────────────────────────────────────────────
async function handleStreamQuest({ dmMessage, headers, qId, qName, secondsNeeded, speedMode = 'normal', ctrl, lang = 'en', quiet = false }) {
    const streamKey = 'call:1:1';
    // Stream: فترات بشرية متغيرة
    const baseInterval = speedMode === 'fast' ? 52000 : 65000;
    let secondsDone = 0;
    const progressLines = [];
    let uiCounter = 0;
    const uiThrottle = speedMode === 'fast' ? 2 : 1;
    const color = TASK_COLORS.STREAM_ON_DESKTOP;
    const startedAt = Date.now();
    const maxMs = (secondsNeeded * 1000) + (12 * 60 * 1000);
    let lastProgress = -1;
    let stuckBeats = 0;

    await sleep(humanDelay(3500, { pct: 0.4, distractionChance: 0.06, distractionMin: 1000, distractionMax: 7000, minMs: 1500 }));

    if (!quiet) {
        await safeEdit(dmMessage, buildProgressComponents(qName, [t(lang, 'quest_starting') || 'Starting...'], { color, showStop: true }));
    }

    while (secondsDone < secondsNeeded) {
        if (ctrl.cancelled) {
            try {
                await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                    method: 'POST', headers,
                    body: JSON.stringify({ stream_key: streamKey, terminal: true }),
                });
            } catch { }
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_stopped') || 'Quest Stopped', [t(lang, 'quest_stopped_by_user') || 'Stopped by user.'], { color }));
            return false;
        }
        if (Date.now() - startedAt > maxMs) {
            progressLines.push('[TIMEOUT] stopped to avoid hang');
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        let resp;
        try {
            resp = await fetchWithRetry(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ stream_key: streamKey, terminal: false }),
            }, { retries: 2, baseDelay: 3000 });
        } catch (err) {
            console.error(`[Handler] stream heartbeat error: ${err.message}`);
            progressLines.push(`[ERROR] ${err.message.slice(0, 80)}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        if (resp.status !== 200) {
            progressLines.push(`[ERROR] heartbeat ${resp.status}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        const data = await resp.json();
        const prog = data?.progress || {};
        secondsDone = prog.STREAM_ON_DESKTOP?.value
            ?? prog.PLAY_ACTIVITY?.value
            ?? Object.values(prog).find(p => p && typeof p.value === 'number')?.value
            ?? secondsDone
            ?? 0;

        if (secondsDone <= lastProgress) {
            stuckBeats++;
            if (stuckBeats >= 8) {
                progressLines.push('[STUCK] progress frozen — stop');
                await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
                return false;
            }
        } else {
            stuckBeats = 0;
            lastProgress = secondsDone;
        }

        const percent = Math.min(100, Math.floor((secondsDone / secondsNeeded) * 100));
        const eta = formatEta(secondsNeeded - secondsDone);
        uiCounter++;

        if (uiCounter >= uiThrottle || secondsDone >= secondsNeeded) {
            progressLines.push(`[PROGRESS] ${Math.floor(secondsDone)}/${secondsNeeded}s`);
            if (progressLines.length > 8) progressLines.splice(0, progressLines.length - 8);
            if (!quiet || secondsDone >= secondsNeeded) {
                await safeEdit(dmMessage, buildProgressComponents(qName, progressLines, { percent, eta, color, showStop: true }));
            }
            uiCounter = 0;
        }

        const waitMs = humanDelay(baseInterval, {
            pct: speedMode === 'fast' ? 0.28 : 0.36,
            distractionChance: speedMode === 'fast' ? 0.10 : 0.14,
            distractionMin: 7000,
            distractionMax: speedMode === 'fast' ? 30000 : 45000,
            minMs: speedMode === 'fast' ? 30000 : 38000,
        });
        await sleep(waitMs);
    }

    try {
        await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
            method: 'POST', headers,
            body: JSON.stringify({ stream_key: streamKey, terminal: true }),
        });
    } catch { }

    progressLines.push('[DONE] 100%');
    progressLines.push(t(lang, 'quest_done_claim') || '✅ Done — claim your reward');
    await safeEdit(dmMessage, buildProgressComponents(
        t(lang, 'quest_completed_title') || 'Quest Completed!',
        progressLines,
        claimOpts(qId, lang, color)
    ));
    return true;
}

async function handleActivityQuest({ dmMessage, headers, qId, qName, secondsNeeded, speedMode = 'normal', ctrl, lang = 'en', quiet = false }) {
    const streamKey = 'call:1:1';
    // Activity: فترات بشرية متغيرة
    const baseInterval = speedMode === 'fast' ? 52000 : 65000;
    let secondsDone = 0;
    const progressLines = [];
    let uiCounter = 0;
    const uiThrottle = speedMode === 'fast' ? 2 : 1;
    const color = TASK_COLORS.PLAY_ACTIVITY;
    const startedAt = Date.now();
    const maxMs = (secondsNeeded * 1000) + (12 * 60 * 1000);
    let lastProgress = -1;
    let stuckBeats = 0;

    await sleep(humanDelay(3500, { pct: 0.4, distractionChance: 0.06, distractionMin: 1000, distractionMax: 7000, minMs: 1500 }));

    if (!quiet) {
        await safeEdit(dmMessage, buildProgressComponents(qName, [t(lang, 'quest_starting') || 'Starting...'], { color, showStop: true }));
    }

    while (secondsDone < secondsNeeded) {
        if (ctrl.cancelled) {
            try {
                await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                    method: 'POST', headers,
                    body: JSON.stringify({ stream_key: streamKey, terminal: true }),
                });
            } catch { }
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_stopped') || 'Quest Stopped', [t(lang, 'quest_stopped_by_user') || 'Stopped by user.'], { color }));
            return false;
        }
        if (Date.now() - startedAt > maxMs) {
            progressLines.push('[TIMEOUT] stopped to avoid hang');
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        let resp;
        try {
            resp = await fetchWithRetry(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ stream_key: streamKey, terminal: false }),
            }, { retries: 2, baseDelay: 3000 });
        } catch (err) {
            console.error(`[Handler] heartbeat fetch error: ${err.message}`);
            progressLines.push(`[ERROR] ${err.message.slice(0, 80)}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        if (resp.status !== 200) {
            progressLines.push(`[ERROR] heartbeat ${resp.status}`);
            await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
            return false;
        }

        const data = await resp.json();
        secondsDone = data?.progress?.PLAY_ACTIVITY?.value || secondsDone || 0;
        if (secondsDone <= lastProgress) {
            stuckBeats++;
            if (stuckBeats >= 8) {
                progressLines.push('[STUCK] progress frozen — stop');
                await safeEdit(dmMessage, buildProgressComponents(t(lang, 'quest_error') || 'Quest Error', progressLines, { color }));
                return false;
            }
        } else {
            stuckBeats = 0;
            lastProgress = secondsDone;
        }

        const percent = Math.min(100, Math.floor((secondsDone / secondsNeeded) * 100));
        const eta = formatEta(secondsNeeded - secondsDone);
        uiCounter++;

        if (uiCounter >= uiThrottle || secondsDone >= secondsNeeded) {
            progressLines.push(`[PROGRESS] ${Math.floor(secondsDone)}/${secondsNeeded}s`);
            if (progressLines.length > 8) progressLines.splice(0, progressLines.length - 8);
            if (!quiet || secondsDone >= secondsNeeded) {
                await safeEdit(dmMessage, buildProgressComponents(qName, progressLines, { percent, eta, color, showStop: true }));
            }
            uiCounter = 0;
        }

        const waitMs = humanDelay(baseInterval, {
            pct: speedMode === 'fast' ? 0.28 : 0.36,
            distractionChance: speedMode === 'fast' ? 0.10 : 0.14,
            distractionMin: 7000,
            distractionMax: speedMode === 'fast' ? 30000 : 45000,
            minMs: speedMode === 'fast' ? 30000 : 38000,
        });
        await sleep(waitMs);
    }

    try {
        await fetch(`https://discord.com/api/v9/quests/${qId}/heartbeat`, {
            method: 'POST', headers,
            body: JSON.stringify({ stream_key: streamKey, terminal: true }),
        });
    } catch { }

    progressLines.push('[DONE] 100%');
    progressLines.push(t(lang, 'quest_done_claim') || '✅ Done — claim your reward');
    await safeEdit(dmMessage, buildProgressComponents(
        t(lang, 'quest_completed_title') || 'Quest Completed!',
        progressLines,
        claimOpts(qId, lang, color)
    ));
    return true;
}

// ─── Core quest runner ────────────────────────────────────────────────────────
async function runQuest({ dmMessage, headers, qId, qName, questConfig, speedMode, ctrl, lang = 'en', quiet = false, token = null }) {
    const taskConfig = questConfig.task_config || questConfig.task_config_v2 || questConfig.taskConfigV2 || questConfig.taskConfig || {};
    const tasks = taskConfig.tasks || {};

    const taskName = detectTaskName(tasks);

    if (!taskName) {
        await dmMessage.edit(buildProgressComponents(qName, [`${EMOJIES.error} Unknown quest type`]));
        return false;
    }

    // Join Server / Collect cards / achievements / third-party → manual only
    if (isManualTaskName(taskName)) {
        const req = getManualRequirement(taskName, questConfig);
        const lines = [
            `${EMOJIES.error} مهمة يدوية — البوت ما يقدر يكملها`,
            `النوع: \`${taskName}\``,
            '',
            `📋 الشرط: ${req.ar}`,
            req.en ? `EN: ${req.en}` : null,
            req.url ? `رابط: ${req.url}` : null,
            '',
            'سوّيها بنفسك من Quest Home بعدين ارجع استلم المكافأة.',
        ].filter(Boolean);
        await dmMessage.edit(buildProgressComponents(qName, lines));
        return false;
    }

    const secondsNeeded = tasks[taskName]?.target;
    if (!secondsNeeded) {
        await dmMessage.edit(buildProgressComponents(qName, [`${EMOJIES.error} Missing quest target time`]));
        return false;
    }

    const common = { dmMessage, headers, qId, qName, secondsNeeded, ctrl, lang, quiet, token };
    if (taskName.startsWith('WATCH')) {
        return handleVideoQuest(common);
    } else if (isPlayTask(taskName) || taskName === 'PLAY_ON_DESKTOP') {
        return handlePlayQuest({ ...common, questConfig, speedMode, taskName });
    } else if (isStreamTask(taskName)) {
        return handleStreamQuest({ ...common, speedMode });
    } else if (taskName === 'PLAY_ACTIVITY') {
        return handleActivityQuest({ ...common, speedMode });
    }

    // Manual / unsupported (Join Server, Collect cards, achievements, third-party...)
    const req = getManualRequirement(taskName, questConfig);
    const lines = [
        `${EMOJIES.error} مهمة يدوية — البوت ما يقدر يكملها`,
        `النوع: \`${taskName}\``,
        '',
        `📋 الشرط: ${req.ar}`,
        req.en ? `EN: ${req.en}` : null,
        req.url ? `رابط: ${req.url}` : null,
        '',
        'سوّيها بنفسك من Quest Home بعدين ارجع استلم المكافأة.',
    ].filter(Boolean);
    await dmMessage.edit(buildProgressComponents(qName, lines));
    return false;
}

// ─── Solve Quest (interactive - triggered by slash command) ────────────────────
// sendClaimReminder:
//   true  = تذكير بعد كل مهمة (وضع عادي /quest)
//   false = بدون تذكير (VIP أثناء Auto All — التذكير مرة واحدة بعد ما تخلص كل المهام)
async function solveQuest({ interaction, token, qId, qName, questConfig, speedMode = 'normal', sendClaimReminder = true, isVip = false }) {
    const cleanToken = sanitizeToken(token);
    const headers = getHeaders(cleanToken);
    const userId = interaction.user.id;
    const lang = getLanguage(userId) || 'en';
    const quiet = getQuietMode(userId);

    await acquireRunSlot(!!isVip);
    activeQuestUserId = userId;
    try {
        let dmMessage;
        try {
            const dmChannel = await interaction.user.createDM();
            dmMessage = await dmChannel.send(buildProgressComponents(qName, [t(lang, 'quest_enrolling') || 'Enrolling...'], { showStop: true }));
        } catch {
            try {
                await interaction.followUp({
                    content: `${EMOJIES.error} Could not send DM. Please enable DMs from server members.`,
                    ephemeral: true,
                });
            } catch { }
            return false;
        }

        // Newer Discord enroll body (location alone often returns Unknown quest)
        const enrollBody = {
            location: 11,
            is_targeted: false,
            metadata_raw: null,
            metadata_sealed: null,
        };
        if (questConfig && questConfig.traffic_metadata_raw != null) {
            enrollBody.traffic_metadata_raw = questConfig.traffic_metadata_raw;
        }
        if (questConfig && questConfig.traffic_metadata_sealed != null) {
            enrollBody.traffic_metadata_sealed = questConfig.traffic_metadata_sealed;
        }
        if (questConfig && questConfig._questRoot) {
            const root = questConfig._questRoot;
            if (root.traffic_metadata_raw != null) enrollBody.traffic_metadata_raw = root.traffic_metadata_raw;
            if (root.traffic_metadata_sealed != null) enrollBody.traffic_metadata_sealed = root.traffic_metadata_sealed;
        }

        // Enroll عبر الطابور الآمن (بدون بروكسي)
        let enrollResp = null;
        let rateLimited = false;
        let retryAfterSec = 60;

        try {
            enrollResp = await fetchWithRetry(
                `https://discord.com/api/v9/quests/${qId}/enroll`,
                { method: 'POST', headers, body: JSON.stringify(enrollBody) },
                { retries: 1, baseDelay: 4000, maxWait: 120, token: cleanToken }
            );
        } catch (err) {
            const msg = err.message || '';
            if (/429/i.test(msg)) {
                const m = msg.match(/(\d+(?:\.\d+)?)\s*s/i);
                retryAfterSec = m ? Math.ceil(Number(m[1])) : 60;
                await safeEdit(dmMessage, buildProgressComponents(qName, [
                    `⛔ بلعت Rate Limit`,
                    `⏳ بنتظر ~${retryAfterSec}s لين ينفك...`,
                    `بعدين البوت يكمل لحاله`,
                ]));
                return `RATE_LIMITED:${retryAfterSec}`;
            }
            await safeEdit(dmMessage, buildProgressComponents(qName, [
                `${EMOJIES.error} Network error during enroll: ${msg.slice(0, 80)}`,
            ]));
            return false;
        }

        if (!enrollResp || ![200, 204].includes(enrollResp.status)) {
            const errText = enrollResp ? await enrollResp.text().catch(() => '') : '';
            if (enrollResp && (enrollResp.status === 404 || /unknown quest/i.test(errText))) {
                await safeEdit(dmMessage, buildProgressComponents(qName, [
                    `${EMOJIES.error} ${t(lang, 'enroll_unknown') || 'Unknown quest — Discord rejected enrollment.'}`,
                ]));
                return false;
            }
            if (enrollResp && enrollResp.status === 401) {
                // إعادة توليد البصمة — ممكن تكون البصمة القديمة انكشفت
                try { resetFingerprint(cleanToken); } catch { }
                // تأكد: هل التوكن فعلاً ميت؟
                let reallyDead = false;
                try {
                    let checkAgent = null;
                    try {
                        const { getFetchAgent } = require('../utils/proxy');
                        checkAgent = getFetchAgent(userId);
                    } catch { }
                    const check = await fetch('https://discord.com/api/v9/users/@me', checkAgent ? { headers, agent: checkAgent } : { headers });
                    reallyDead = check.status === 401 || check.status === 403;
                } catch { reallyDead = true; }

                if (reallyDead) {
                    try {
                        const { setTokenValid } = require('../database/db');
                        setTokenValid(userId, false);
                    } catch { }
                    await safeEdit(dmMessage, buildProgressComponents(qName, [
                        `${EMOJIES.error} التوكن انرفض (401) — ديسكورد غيّره أو أبطله.`,
                        'غالباً بسبب اختلاف IP (Railway ≠ بيتك).',
                        '1) اضبط بروكسي سكني: `/proxy action:set url:...`',
                        '2) سكّر ديسكورد → توكن جديد من `/script`',
                        '3) حط التوكن وشغّل مرة ثانية',
                        '⚠️ لا تلصق التوكن في الشات العام.',
                    ]));
                } else {
                    await safeEdit(dmMessage, buildProgressComponents(qName, [
                        `${EMOJIES.error} التسجيل فشل (401) لكن التوكن لسا شغال.`,
                        'غالباً ضغط مؤقت / حظر enroll على المهمة.',
                        'انتظر دقيقة وجرب نفس المهمة أو مهمة ثانية.',
                    ]));
                }
                return false;
            }
            if (enrollResp && enrollResp.status === 403) {
                await safeEdit(dmMessage, buildProgressComponents(qName, [
                    `${EMOJIES.error} ${t(lang, 'enroll_forbidden') || 'Forbidden (403) — region/age or enrollment blocked.'}`,
                ]));
                return false;
            }
            if (enrollResp && enrollResp.status === 429) {
                rateLimited = true;
                try {
                    const j = JSON.parse(errText);
                    if (j.retry_after) retryAfterSec = Math.ceil(Number(j.retry_after));
                } catch { }
                await safeEdit(dmMessage, buildProgressComponents(qName, [
                    `⛔ بلعت Rate Limit`,
                    `⏳ بنتظر ~${retryAfterSec}s ثم نكمل لحاله`,
                ]));
                return `RATE_LIMITED:${retryAfterSec}`;
            }
            await safeEdit(dmMessage, buildProgressComponents(qName, [
                `${EMOJIES.error} Enroll failed (${enrollResp ? enrollResp.status : '?'}) ${errText.slice(0, 80)}`,
            ]));
            return false;
        }

        const key = `${userId}_${qId}`;
        const ctrl = { cancelled: false };
        runningTasks.set(key, ctrl);

        try {
            const completed = await runQuest({ dmMessage, headers, qId, qName, questConfig, speedMode, ctrl, lang, quiet, token: cleanToken });
            if (completed) {
                try { incrementQuestStats(userId, qName); } catch { }
                if (sendClaimReminder && !quiet && shouldSendClaimReminder(userId)) {
                    markClaimReminderSent(userId);
                    setTimeout(async () => {
                        try {
                            await interaction.user.send({
                                content: t(lang, 'claim_reminder', {
                                    name: qName,
                                    url: `https://discord.com/quests/${qId}`,
                                }),
                            });
                        } catch { }
                    }, CLAIM_REMINDER_MS);
                }
            }
            return completed;
        } finally {
            runningTasks.delete(key);
        }
    } finally {
        activeQuestUserId = null;
        releaseRunSlot();
    }
}

// ─── Auto Solve Quest (no Interaction - for scheduled auto mode) ───────────────
// في الـ auto mode البوت ميبعتش DM للـ enroll أو progress
// بيبعت DM بس في حالتين: اكتشاف كويست جديد (في notifier) + اكتمال الكويست (في notifier)
async function autoSolveQuest({ user, token, qId, qName, questConfig, speedMode = 'fast' }) {
    const cleanToken = sanitizeToken(token);
    const headers = getHeaders(cleanToken);
    const lang = getLanguage(user.id) || 'en';
    // VIP Auto: always quiet progress (reminder-only mode)
    const quiet = true;
    activeQuestUserId = user.id;

    const enrollBody = {
        location: 11,
        is_targeted: false,
        metadata_raw: null,
        metadata_sealed: null,
    };
    if (questConfig && questConfig.traffic_metadata_raw != null) {
        enrollBody.traffic_metadata_raw = questConfig.traffic_metadata_raw;
    }
    if (questConfig && questConfig.traffic_metadata_sealed != null) {
        enrollBody.traffic_metadata_sealed = questConfig.traffic_metadata_sealed;
    }
    if (questConfig && questConfig._questRoot) {
        const root = questConfig._questRoot;
        if (root.traffic_metadata_raw != null) enrollBody.traffic_metadata_raw = root.traffic_metadata_raw;
        if (root.traffic_metadata_sealed != null) enrollBody.traffic_metadata_sealed = root.traffic_metadata_sealed;
    }

    let enrollResp = null;
    try {
        enrollResp = await fetchWithRetry(
            `https://discord.com/api/v9/quests/${qId}/enroll`,
            { method: 'POST', headers, body: JSON.stringify(enrollBody) },
            { retries: 2, baseDelay: 4000, maxWait: 120, token }
        );
    } catch (err) {
        console.error(`[AutoSolve] Enroll failed for ${qId}: ${err.message}`);
        return false;
    }

    if (!enrollResp || ![200, 204].includes(enrollResp.status)) {
        const errText = enrollResp ? await enrollResp.text().catch(() => '') : '';
        console.error(`[AutoSolve] Enroll status ${enrollResp ? enrollResp.status : '?'} for ${qId}: ${errText.slice(0, 100)}`);
        return false;
    }

    // Silent progress — log only (reminder-only for VIP auto)
    const silentMessage = {
        edit: async (payload) => {
            try {
                const lines = payload?.components?.[0]?.components
                    ?.filter(c => c.type === 10)
                    ?.map(c => c.content)
                    ?.join(' | ') || '';
                console.log(`[AutoSolve] [${qName}] ${lines}`);
            } catch {}
        },
    };

    const key = `${user.id}_${qId}`;
    const ctrl = { cancelled: false };
    runningTasks.set(key, ctrl);

    try {
        const completed = await runQuest({
            dmMessage: silentMessage, headers, qId, qName, questConfig, speedMode, ctrl, lang, quiet, token: cleanToken,
        });
        if (completed) {
            try { incrementQuestStats(user.id, qName); } catch { }
            // تذكير مرة باليوم كحد أقصى (إلا إذا quiet_mode)
            if (!getQuietMode(user.id) && shouldSendClaimReminder(user.id)) {
                markClaimReminderSent(user.id);
                setTimeout(async () => {
                    try {
                        await user.send({
                            content: t(lang, 'claim_reminder', {
                                name: qName,
                                url: `https://discord.com/quests/${qId}`,
                            }),
                        });
                    } catch { }
                }, CLAIM_REMINDER_MS);
            }
        }
        return completed;
    } finally {
        runningTasks.delete(key);
        activeQuestUserId = null;
    }
}

module.exports = {
    solveQuest,
    autoSolveQuest,
    stopQuestTask,
    detectTaskName,
};
