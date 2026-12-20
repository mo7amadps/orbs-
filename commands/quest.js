/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
const {
    SlashCommandBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    PermissionFlagsBits,
} = require('discord.js');

const fetch = require('node-fetch');
const { getHeaders, sanitizeToken, resetFingerprint, rotateSessionIds } = require('../utils/headers');
const { EMOJIES } = require('../utils/emojis');
const {
    getToken, setToken, getUserStats, getFirstToken, getTokenRow,
    getLanguage, setTokenValid, setSetting, getSetting,
    shouldSendClaimReminder, markClaimReminderSent,
    saveActiveQueue, updateActiveQueue, getActiveQueue, deleteActiveQueue, getRunningQueues,
} = require('../database/db');
const { solveQuest, stopQuestTask, autoSolveQuest } = require('../handler/handler');
const { buildQuestEmbed, extractQuestInfo, isManualTaskName } = require('../utils/questCard');
const { t } = require('../utils/i18n');
const { isVip, isGuildMember, isStarter } = require('../utils/permissions');
const { requireStart, requireStarter, requirePro, isOwner } = require('../utils/guards');
const { config } = require('../utils/config');

const userQuestState = new Map();

// كولداون أطول = أقل ضغط على ديسكورد وأقل Rate Limit بعد 3 مهام
const COOLDOWN_NORMAL = 360; // 6 دقائق بين المهام اليدوية (أساس)
const COOLDOWN_VIP = 420;    // 7 دقائق بين مهام Auto All (أساس)

/**
 * كولداون بشري متغير بين المهام
 * - أساس ± تباين عشوائي
 * - أحياناً راحة أطول (كأنه الشخص وقف شوي)
 */
function humanCooldownSec(baseSec, options = {}) {
    const {
        variancePct = 0.22,       // ±22% تباين
        longBreakChance = 0.18,   // احتمال راحة أطول
        longBreakMin = 90,        // أقل راحة إضافية (ثواني)
        longBreakMax = 280,       // أعلى راحة إضافية
        minSec = 180,
    } = options;

    let sec = baseSec * (1 + (Math.random() * 2 - 1) * variancePct);
    if (Math.random() < longBreakChance) {
        sec += longBreakMin + Math.random() * (longBreakMax - longBreakMin);
    }
    // تباين صغير إضافي عشان ما تتكرر نفس المدة
    sec += (Math.random() - 0.5) * 40;
    return Math.max(minSec, Math.round(sec));
}

/** Estimate total Auto All time: sum of quest minutes + average human cooldowns */
function estimateQueueTime(quests, cooldownSec) {
    let totalSec = 0;
    const n = quests.length;
    for (const q of quests) {
        const info = extractQuestInfo(q);
        totalSec += (info.minutes || 0) * 60;
    }
    // متوسط كولداون بشري (أساس + هامش راحة)
    const avgCooldown = Math.round(cooldownSec * 1.12);
    if (n > 1) totalSec += (n - 1) * avgCooldown;
    const mins = Math.ceil(totalSec / 60);
    if (mins < 1) return { totalSec, label: '<1m', mins: 1 };
    if (mins < 60) return { totalSec, label: `~${mins}m`, mins };
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return { totalSec, label: m ? `~${h}h ${m}m` : `~${h}h`, mins };
}

async function waitQuestCooldown(interaction, state, nextQuestName, cooldownSec, lang) {
    const deadline = Date.now() + cooldownSec * 1000;
    let lastDisplayedSecond = null;
    // تحديث الواجهة كل 12–18 ثانية بشكل غير منتظم (أسلوب بشري)
    let nextUiTick = 12 + Math.floor(Math.random() * 7);

    while (state.isRunning) {
        const remainingSeconds = Math.ceil((deadline - Date.now()) / 1000);
        if (remainingSeconds <= 0) break;

        if (remainingSeconds <= nextUiTick || (remainingSeconds % nextUiTick === 0 && remainingSeconds !== lastDisplayedSecond)) {
            lastDisplayedSecond = remainingSeconds;
            nextUiTick = 12 + Math.floor(Math.random() * 8);
            try {
                const mins = Math.floor(remainingSeconds / 60);
                const secs = remainingSeconds % 60;
                const timeStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
                await interaction.editReply({
                    content: `${t(lang, 'cooldown_wait', { name: nextQuestName, sec: remainingSeconds })}\n⏳ باقي تقريباً **${timeStr}**\n⏹️ Stop يلغي الانتظار والطابور`,
                    components: [buildStopOnlyButton()],
                });
            } catch { }
        }
        // نوم متغير شوي بدل ثانية ثابتة
        const tick = Math.min(900 + Math.floor(Math.random() * 400), Math.max(200, deadline - Date.now()));
        await new Promise(resolve => setTimeout(resolve, tick));
    }

    if (state.isRunning) {
        try {
            await interaction.editReply({ content: t(lang, 'cooldown_done', { name: nextQuestName }), components: [buildStopOnlyButton()] });
        } catch { }
    }
    return state.isRunning;
}


/** Wait out Discord rate limit / enrollment pressure; Stop cancels */
async function waitEnrollmentBlock(interaction, state, retryAfterSec, lang) {
    const raw = Math.max(0, Number(retryAfterSec) || 120);
    // حظر طويل (أكثر من 30 دقيقة) — ما نعلق البوت ساعات؛ نبلّغ ونوقف
    const LONG_BLOCK_SEC = 30 * 60;
    if (raw > LONG_BLOCK_SEC) {
        const hours = (raw / 3600).toFixed(1);
        const untilTs = Math.floor(Date.now() / 1000) + Math.floor(raw);
        try {
            await interaction.editReply({
                content: [
                    '⛔ **حظر تسجيل طويل من ديسكورد**',
                    `المدة تقريباً: **~${hours} ساعة** (${Math.floor(raw / 60)} دقيقة)`,
                    `يفك تقريباً: <t:${untilTs}:f> (<t:${untilTs}:R>)`,
                    'ما راح ننتظر كل هالمدة — وقفنا الطابور.',
                    'ارجع بعد ما يفك الحظر وشغّل `/vip-quest` من جديد.',
                ].join('\n'),
                components: [],
            });
        } catch { }
        state.isRunning = false;
        return false;
    }

    const sec = Math.max(15, Math.min(raw, 30 * 60)); // 15s .. 30m
    const deadline = Date.now() + sec * 1000;
    let lastShown = null;
    while (state.isRunning) {
        const remaining = Math.ceil((deadline - Date.now()) / 1000);
        if (remaining <= 0) break;
        if (remaining % 10 === 0 && remaining !== lastShown) {
            lastShown = remaining;
            try {
                await interaction.editReply({
                    content: [
                        '⛔ **ديسكورد حاجب التسجيل مؤقتاً**',
                        `⏳ انتظار تلقائي: **${remaining}s** ثم نكمل الطابور`,
                        '⏹️ Stop يلغي الانتظار والطابور',
                    ].join('\n'),
                    components: [buildStopOnlyButton()],
                });
            } catch { }
        }
        await new Promise(r => setTimeout(r, Math.min(1000, deadline - Date.now())));
    }
    return state.isRunning;
}

/**
 * يتحقق من التوكن ويجيب معلومات الحساب (username) عشان نتأكد إنه توكن الشخص نفسه
 */
async function verifyToken(token) {
    try {
        const clean = sanitizeToken(token);
        if (!clean || clean.length < 20) {
            return { ok: false, status: 401, user: null, error: 'token too short' };
        }
        const headers = getHeaders(clean);
        const resp = await fetch('https://discord.com/api/v9/users/@me', { headers });
        if (resp.status === 401 || resp.status === 403) {
            return { ok: false, status: resp.status, user: null };
        }
        if (resp.status !== 200) {
            return { ok: false, status: resp.status, user: null };
        }
        const user = await resp.json();
        const username = user.global_name || user.username || 'Unknown';
        const tag = user.discriminator && user.discriminator !== '0'
            ? `${user.username}#${user.discriminator}`
            : username;
        return {
            ok: true,
            status: 200,
            user: {
                id: user.id,
                username: user.username,
                global_name: user.global_name,
                tag,
                display: tag,
            },
        };
    } catch (err) {
        return { ok: false, status: 0, user: null, error: err.message };
    }
}

/**
 * يجيب المهام المخصصة لهذا الحساب فقط (حسب التوكن)
 * من endpoint: /quests/@me
 */
async function fetchActiveQuests(token) {
    const headers = getHeaders(token);
    const resp = await fetch('https://discord.com/api/v9/quests/@me', { headers });
    const respText = await resp.text();
    if (resp.status !== 200) {
        return { ok: false, status: resp.status, text: respText, quests: [] };
    }
    let data;
    try {
        data = JSON.parse(respText);
    } catch {
        return { ok: false, status: resp.status, text: respText, quests: [] };
    }
    const blockedUntil = data.quest_enrollment_blocked_until || null;
    const allQuests = data.quests || [];
    const excludedIds = new Set((data.excluded_quests || []).map(x => String(x?.id || x)));
    const foundQuests = [];
    const now = Date.now();

    for (const q of allQuests) {
        if (!q || !q.id) continue;
        if (q.id === '1412491570820812933') continue;
        if (excludedIds.has(String(q.id))) continue;

        const cfg = { ...(q.config || {}) };
        if (q.traffic_metadata_raw != null) cfg.traffic_metadata_raw = q.traffic_metadata_raw;
        if (q.traffic_metadata_sealed != null) cfg.traffic_metadata_sealed = q.traffic_metadata_sealed;
        cfg._questRoot = q;
        q.config = cfg;

        // ما بدأت بعد
        const startsAt = cfg.starts_at || cfg.startsAt;
        if (startsAt) {
            try { if (now < new Date(startsAt).getTime()) continue; } catch { }
        }
        // منتهية
        const expiresAt = cfg.expires_at || cfg.expiresAt;
        if (expiresAt) {
            try { if (now > new Date(expiresAt).getTime()) continue; } catch { }
        }
        // مكتملة لهذا الحساب
        const userStatus = q.user_status || q.userStatus;
        if (userStatus) {
            const completed = userStatus.completed_at || userStatus.completedAt;
            if (completed) continue;
        }
        foundQuests.push(q);
    }
    return {
        ok: true,
        status: 200,
        text: respText,
        quests: foundQuests,
        total: allQuests.length,
        blockedUntil,
        excluded: data.excluded_quests || [],
        excludedCount: excludedIds.size,
    };
}

function buildQuestSelectMenu(quests) {
    const options = quests.slice(0, 25).map(q => {
        const info = extractQuestInfo(q);
        const desc = info.isManual
            ? `✋ يدوي • ${info.taskLabel || info.taskName}`
            : `${info.gameName} • ${info.taskLabel}`;
        return new StringSelectMenuOptionBuilder()
            .setLabel(info.questName.slice(0, 100))
            .setDescription(desc.slice(0, 100))
            .setValue(q.id);
    });
    return new StringSelectMenuBuilder()
        .setCustomId('quest_select')
        .setPlaceholder('Select a quest / اختر مهمة')
        .addOptions(options);
}

function buildControlButtons(isVipUser) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('quest_stop')
            .setLabel('Stop / توقف')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('⏹️'),
    );
    if (isVipUser) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('quest_auto_all')
                .setLabel('Auto All / أوتو الكل')
                .setStyle(ButtonStyle.Success)
                .setEmoji('⚡'),
        );
    }
    return row;
}

/** أثناء تشغيل Auto All: زر Stop فقط (واضح تحت المهمة الحالية) */
function buildStopOnlyButton() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('quest_stop')
            .setLabel('Stop / توقف')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('⏹️'),
    );
}

function buildFilterButtons(lang) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('quest_filter_all').setLabel(t(lang, 'filter_all')).setStyle(ButtonStyle.Primary).setEmoji('📋'),
        new ButtonBuilder().setCustomId('quest_filter_video').setLabel(t(lang, 'filter_video')).setStyle(ButtonStyle.Secondary).setEmoji('🎬'),
        new ButtonBuilder().setCustomId('quest_filter_play').setLabel(t(lang, 'filter_play')).setStyle(ButtonStyle.Secondary).setEmoji('🎮'),
        new ButtonBuilder().setCustomId('quest_filter_activity').setLabel(t(lang, 'filter_activity')).setStyle(ButtonStyle.Secondary).setEmoji('📞'),
        new ButtonBuilder().setCustomId('quest_filter_expiring').setLabel(t(lang, 'filter_expiring')).setStyle(ButtonStyle.Secondary).setEmoji('⏰'),
    );
}

function filterQuests(quests, filterKey) {
    if (!filterKey || filterKey === 'all') return quests;
    if (filterKey === 'expiring') {
        return [...quests].sort((a, b) => {
            const ea = extractQuestInfo(a).expiresAt ? new Date(extractQuestInfo(a).expiresAt).getTime() : Infinity;
            const eb = extractQuestInfo(b).expiresAt ? new Date(extractQuestInfo(b).expiresAt).getTime() : Infinity;
            return ea - eb;
        });
    }
    return quests.filter(q => {
        const info = extractQuestInfo(q);
        const tn = info.taskName || '';
        if (filterKey === 'video') return tn.startsWith('WATCH');
        if (filterKey === 'play') return tn === 'PLAY_ON_DESKTOP' || tn.startsWith('PLAY_ON_') || tn.startsWith('STREAM');
        if (filterKey === 'activity') return tn === 'PLAY_ACTIVITY' || tn.startsWith('STREAM');
        return true;
    });
}

// ─── Resolve token from option or DB ─────────────────────────────────────────
function resolveToken(interaction) {
    const tokenOption = interaction.options.getString('token');
    if (tokenOption) {
        const token = sanitizeToken(tokenOption);
        if (!token || token.length < 20) return null;
        const tag = interaction.user.tag || interaction.user.username || String(interaction.user.id);
        setToken(interaction.user.id, token, tag);
        // توكن جديد = اعتبره صالح لحد ما يفشل تحقق حقيقي
        try { setTokenValid(interaction.user.id, true); } catch { }
        return token;
    }
    const row = getToken(interaction.user.id);
    if (!row || !row.token) return null;
    return sanitizeToken(row.token) || null;
}

// ─── /quest (Normal) — server only, Starter, ephemeral ───────────────────────
async function handleQuest(client, interaction) {
    if (await requireStarter(client, interaction)) return;
    const lang = getLanguage(interaction.user.id);
    const token = resolveToken(interaction);

    if (!token) {
        return interaction.reply({ content: t(lang, 'no_token'), ephemeral: true });
    }

    // Always interactive run (ephemeral) — Normal mode
    return handleQuestDM(interaction, token, lang, false);
}

// ─── /vip-quest (Pro) — server only, Starter/VIP, ephemeral ──────────────────
async function handleVipQuest(client, interaction) {
    if (await requirePro(client, interaction)) return;
    const lang = getLanguage(interaction.user.id);

    const token = resolveToken(interaction);
    if (!token) {
        return interaction.reply({ content: t(lang, 'no_token'), ephemeral: true });
    }

    return handleQuestDM(interaction, token, lang, true);
}

async function handleQuestDM(interaction, token, lang, isVipMode) {
    const state = userQuestState.get(interaction.user.id);
    if (state && state.isRunning) {
        return interaction.reply({ content: t(lang, 'only_one_running'), ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
        // 1) تحقق من التوكن أولاً — عشان نعرف إنه حساب الشخص نفسه
        const verified = await verifyToken(token);
        if (!verified.ok) {
            if (verified.status === 401 || verified.status === 403) {
                setTokenValid(interaction.user.id, false);
                return interaction.editReply({
                    content: [
                        '❌ **التوكن منتهي أو ديسكورد غيّره**',
                        'ديسكورد أحياناً يبطل التوكن بعد نشاط غريب (بروكسي / IP مختلف / أتمتة).',
                        '',
                        '**الحل:**',
                        '1. افتح ديسكورد من المتصفح وسجّل دخولك من جديد',
                        '2. جيب **توكن جديد** من `/script`',
                        '3. الصقه مع `/quest` أو `/vip-quest`',
                        '',
                        '⚠️ التوكن القديم ما عاد يشتغل — لازم توكن جديد كل مرة يتعطّل.',
                    ].join('\n'),
                });
            }
            return interaction.editReply({
                content: t(lang, 'error') + ` (تحقق التوكن فشل — API ${verified.status || '?'})`,
            });
        }
        const accountLabel = verified.user.display || verified.user.username || verified.user.id;

        // 2) المهام من /quests/@me بنفس التوكن فقط (ما نستخدم توكن أي شخص ثاني)
        const result = await fetchActiveQuests(token);
        if (!result.ok) {
            if (result.status === 401 || result.status === 403) {
                setTokenValid(interaction.user.id, false);
                return interaction.editReply({
                    content: [
                        '❌ **التوكن منتهي أو ديسكورد غيّره**',
                        'جيب توكن **جديد** من `/script` بعد ما تسجّل دخولك من المتصفح، بعدين أعد الأمر.',
                    ].join('\n'),
                });
            }
            return interaction.editReply({ content: t(lang, 'error') + ` API ${result.status}` });
        }
        try { setTokenValid(interaction.user.id, true); } catch { }
        if (result.blockedUntil) {
            try {
                const until = new Date(result.blockedUntil);
                if (until > new Date()) {
                    const untilTs = Math.floor(until.getTime() / 1000);
                    const hoursLeft = ((until.getTime() - Date.now()) / 3600000).toFixed(1);
                    return interaction.editReply({
                        content: [
                            '⛔ **ديسكورد حاجب التسجيل بالمهام**',
                            `الحساب: **${accountLabel}**`,
                            `المتبقي تقريباً: **~${hoursLeft} ساعة**`,
                            `يفك: <t:${untilTs}:f> (<t:${untilTs}:R>)`,
                            'Enrollment blocked — ارجع بعد هذا الوقت.',
                        ].join('\n'),
                    });
                }
            } catch { }
        }

        if (!result.quests.length) {
            return interaction.editReply({
                content: [
                    `🔑 **الحساب:** ${accountLabel}`,
                    t(lang, 'no_active_quests'),
                ].filter(Boolean).join('\n'),
            });
        }

        userQuestState.set(interaction.user.id, {
            token,
            allQuests: result.quests,
            isRunning: false,
            queueMode: false,
            isVipMode,
            currentQuestId: null,
            speedMode: isVipMode ? 'fast' : 'normal',
            qId: null,
            qName: null,
            questConfig: null,
            selectedQuest: null,
            lastFinishedAt: 0,
            accountLabel,
        });

        const selectMenu = buildQuestSelectMenu(result.quests);
        const menuRow = new ActionRowBuilder().addComponents(selectMenu);
        const btnRow = buildControlButtons(isVipMode);

        await interaction.editReply({
            content: [
                `🔑 **الحساب:** **${accountLabel}** (توكنك فقط)`,
                t(lang, 'quest_found', { count: result.quests.length }),
                t(lang, 'select_quest'),
                isVipMode ? '⚡ **VIP** — 5m · Auto All' : '📋 **Normal** — 3m بين المهام اليدوية',
                '',
                '⏹️ Stop يظهر مع بدء المهمة / أثناء التشغيل.',
            ].filter(Boolean).join('\n'),
            components: [menuRow, btnRow],
        });
    } catch (err) {
        await interaction.editReply({ content: t(lang, 'error') + `: ${err.message}` });
    }
}

// ─── /stats ──────────────────────────────────────────────────────────────────
async function handleStats(client, interaction) {
    if (await requireStarter(client, interaction)) return;
    const lang = getLanguage(interaction.user.id);
    const stats = getUserStats(interaction.user.id);
    const row = getTokenRow(interaction.user.id);
    const state = userQuestState.get(interaction.user.id);

    const completed = (stats && stats.quests_completed) || 0;
    const lastName = (stats && stats.last_quest_name) || '—';
    let lastTime = '—';
    if (stats && stats.last_completed_at) {
        lastTime = `<t:${Math.floor(stats.last_completed_at)}:R>`;
    }
    const hasToken = !!(row && row.token);
    const tokenOk = !(row && row.token_valid === 0);
    const autoOn = !!(stats && stats.auto_quest);
    const running = state && state.isRunning
        ? (state.queueMode ? `Queue (${state.qName || '...'})` : `Running: ${state.qName || '...'}`)
        : '—';

    await interaction.reply({
        flags: 1 << 15,
        ephemeral: true,
        components: [
            {
                type: 17,
                components: [
                    { type: 10, content: t(lang, 'stats_title') },
                    { type: 14, divider: true, spacing: 1 },
                    {
                        type: 10,
                        content: [
                            `**Completed:** ${completed}`,
                            `**Last quest:** ${lastName}`,
                            `**Last time:** ${lastTime}`,
                            `**Token:** ${hasToken ? (tokenOk ? EMOJIES.success + ' OK' : EMOJIES.error + ' Expired') : EMOJIES.error + ' None'}`,
                            `**Auto (VIP):** ${autoOn ? 'ON' : 'OFF'}`,
                            `**Status:** ${running}`,
                            `**Language:** ${lang}`,
                        ].join('\n'),
                    },
                ],
            },
        ],
    });
}

// ─── /quest-room (Starter only, server only) ─────────────────────────────────
async function handleQuestRoom(client, interaction) {
    if (await requireStarter(client, interaction)) return;
    const lang = getLanguage(interaction.user.id);

    const channel = interaction.options.getChannel('channel');
    if (!channel) {
        return interaction.reply({ content: 'Specify a channel.', ephemeral: true });
    }

    setSetting('QUEST_ROOM_CHANNEL_ID', channel.id);
    config.QUEST_ROOM_CHANNEL_ID = channel.id;

    await interaction.reply({
        content: t(lang, 'quest_room_set', { channel: `<#${channel.id}>` }),
        ephemeral: true,
    });
}

// ─── /claim (Pro / VIP / Starter only) ───────────────────────────────────────
const CLAIM_DELAY_MS = 2500;

async function handleClaim(client, interaction) {
    if (await requirePro(client, interaction)) return;
    const lang = getLanguage(interaction.user.id);

    const token = resolveToken(interaction);
    if (!token) {
        return interaction.reply({ content: t(lang, 'no_token'), ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
        // تحقق من التوكن أولاً
        const verified = await verifyToken(token);
        if (!verified.ok) {
            if (verified.status === 401 || verified.status === 403) {
                setTokenValid(interaction.user.id, false);
                return interaction.editReply({ content: t(lang, 'token_invalid') });
            }
            return interaction.editReply({ content: t(lang, 'error') + ` (token check ${verified.status || '?'})` });
        }
        const accountLabel = verified.user.display || verified.user.username || verified.user.id;

        const headers = getHeaders(token);
        const resp = await fetch('https://discord.com/api/v9/quests/@me', { headers });
        if (resp.status === 401) {
            setTokenValid(interaction.user.id, false);
            return interaction.editReply({ content: t(lang, 'token_invalid') });
        }
        if (resp.status !== 200) {
            const body = await resp.text();
            return interaction.editReply({ content: t(lang, 'error') + ` (${resp.status}) ${body.slice(0, 100)}` });
        }

        const data = await resp.json();
        const allQuests = data.quests || [];
        const claimable = [];

        for (const q of allQuests) {
            const cfg = q.config || {};
            const rewards = (cfg.rewards_config || {}).rewards || [];
            const hasOrbs = rewards.some(r => (r.orb_quantity || 0) > 0 || r.type === 4);
            if (!hasOrbs) continue;

            const us = q.user_status || {};
            if (us.claimed_at || us.claimedAt) continue;

            const completed = us.completed_at || us.completedAt;
            if (completed) {
                claimable.push(q);
                continue;
            }

            const progress = us.progress || {};
            const taskConfig = cfg.task_config || cfg.task_config_v2 || cfg.taskConfigV2 || cfg.taskConfig || {};
            const tasks = taskConfig.tasks || {};
            const taskName = Object.keys(tasks)[0];
            if (taskName && tasks[taskName] && progress[taskName]) {
                const target = tasks[taskName].target || 0;
                const value = progress[taskName].value || 0;
                if (target > 0 && value >= target) claimable.push(q);
            }
        }

        if (!claimable.length) {
            return interaction.editReply({
                content: `🔑 **الحساب:** ${accountLabel}\n${EMOJIES.success} No Orb rewards ready to claim.\nFinish quests with \`/vip-quest\` first.`,
            });
        }

        await interaction.editReply({
            content: `🔑 **الحساب:** ${accountLabel}\n${EMOJIES.orbs} Found **${claimable.length}** reward(s). Claiming in order...`,
        });

        const results = [];
        let totalOrbs = 0;
        let okCount = 0;

        for (let i = 0; i < claimable.length; i++) {
            const q = claimable[i];
            const cfg = q.config || {};
            const messages = cfg.messages || {};
            const qName = messages.quest_name || messages.questName || q.id;
            const rewards = (cfg.rewards_config || {}).rewards || [];
            const orbs = rewards.reduce((s, r) => s + (r.orb_quantity || 0), 0);

            try {
                const claimResp = await fetch(`https://discord.com/api/v9/quests/${q.id}/claim-reward`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ location: 11, platform: 1 }),
                });
                if ([200, 204].includes(claimResp.status)) {
                    okCount++;
                    totalOrbs += orbs;
                    results.push(`${EMOJIES.success} **${qName}** — +${orbs || '?'} Orbs`);
                } else {
                    const errText = await claimResp.text().catch(() => '');
                    results.push(`${EMOJIES.error} **${qName}** — fail (${claimResp.status}) ${errText.slice(0, 60)}`);
                }
            } catch (err) {
                results.push(`${EMOJIES.error} **${qName}** — ${err.message}`);
            }

            try {
                await interaction.editReply({
                    content: [`${EMOJIES.orbs} Claiming (${i + 1}/${claimable.length})`, ...results.slice(-8)].join('\n'),
                });
            } catch { }

            if (i < claimable.length - 1) {
                await new Promise(r => setTimeout(r, CLAIM_DELAY_MS));
            }
        }

        await interaction.editReply({
            content: [
                `### ${EMOJIES.orbs} Claim finished`,
                `Success: **${okCount}** / ${claimable.length}`,
                totalOrbs > 0 ? `Orbs ~ **+${totalOrbs}**` : '',
                '',
                ...results,
                '',
                '_If one failed due to captcha, claim it manually in Discord Quests page._',
            ].filter(Boolean).join('\n'),
        });
    } catch (err) {
        await interaction.editReply({ content: t(lang, 'error') + `: ${err.message}` });
    }
}

// ─── Quest interactions (select + buttons) ───────────────────────────────────
async function handleQuestInteraction(client, interaction) {
    const lang = getLanguage(interaction.user.id);
    const userId = interaction.user.id;
    let state = userQuestState.get(userId);

    // Quest-room "Do with Bot" button
    if (interaction.isButton() && interaction.customId.startsWith('questroom_do_')) {
        return interaction.reply({
            content: '📬 Open DM with the bot and use `/quest` or `/vip-quest` to run this quest.\nUse `/start` first if you haven\'t chosen a language.',
            ephemeral: true,
        });
    }

    // Stop button — يلغي المهمة الحالية + طابور Auto All
    if (interaction.isButton() && interaction.customId === 'quest_stop') {
        if (state) {
            state.isRunning = false;
            if (state.qId) stopQuestTask(userId, state.qId);
            try { deleteActiveQueue(userId); } catch { }
            // لا نحذف الـ state فوراً أثناء الطابور؛ isRunning=false يكفي يوقف الحلقات
            try {
                await interaction.update({
                    content: '⏹️ **تم الإيقاف** — توقفت المهمة/الطابور.',
                    components: [],
                });
                return;
            } catch { }
        }
        try { deleteActiveQueue(userId); } catch { }
        return interaction.reply({ content: '⏹️ تم الإيقاف.', ephemeral: true });
    }

    // Auto All (VIP) — first pick mode: all / video / play
    if (interaction.isButton() && interaction.customId === 'quest_auto_all') {
        if (!state || !state.isVipMode) {
            return interaction.reply({ content: t(lang, 'vip_only'), ephemeral: true });
        }
        if (state.isRunning) {
            return interaction.reply({ content: t(lang, 'only_one_running'), ephemeral: true });
        }
        const modeRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('quest_auto_mode_all').setLabel('كل المهام').setStyle(ButtonStyle.Success).setEmoji('⚡'),
            new ButtonBuilder().setCustomId('quest_auto_mode_video').setLabel('فيديو فقط').setStyle(ButtonStyle.Primary).setEmoji('🎬'),
            new ButtonBuilder().setCustomId('quest_auto_mode_play').setLabel('ألعاب فقط').setStyle(ButtonStyle.Primary).setEmoji('🎮'),
        );
        return interaction.reply({
            content: '**Auto All — اختر النوع:**\n• كل المهام\n• فيديو فقط\n• ألعاب (Play) فقط\n\nالمهام الفاشلة راح تتعدّى ويكمل الباقي.',
            components: [modeRow],
            ephemeral: true,
        });
    }

    // Auto All — اختيار النوع ثم بانل تأكيد (أسماء + مدة كل مهمة)
    if (interaction.isButton() && interaction.customId.startsWith('quest_auto_mode_')) {
        if (!state || !state.isVipMode) {
            return interaction.reply({ content: t(lang, 'vip_only'), ephemeral: true });
        }
        if (state.isRunning) {
            return interaction.reply({ content: t(lang, 'only_one_running'), ephemeral: true });
        }

        const mode = interaction.customId.replace('quest_auto_mode_', ''); // all | video | play
        let pool = [...(state.allQuests || [])];
        if (mode === 'video') {
            pool = pool.filter(q => {
                const tn = extractQuestInfo(q).taskName || '';
                return tn.startsWith('WATCH');
            });
        } else if (mode === 'play') {
            pool = pool.filter(q => {
                const tn = extractQuestInfo(q).taskName || '';
                return tn === 'PLAY_ON_DESKTOP' || tn === 'PLAY_ACTIVITY' || tn.startsWith('PLAY_') || tn.startsWith('STREAM');
            });
        }

        const manualSkipped = pool.filter(q => extractQuestInfo(q).isManual);
        pool = pool.filter(q => !extractQuestInfo(q).isManual);

        if (!pool.length) {
            const names = manualSkipped.slice(0, 5).map(q => extractQuestInfo(q).questName).join(', ');
            return interaction.reply({
                content: [
                    '📭 ما في مهام أوتوماتيك من هالنوع حالياً.',
                    manualSkipped.length
                        ? `✋ تم استبعاد ${manualSkipped.length} مهمة يدوية: ${names}${manualSkipped.length > 5 ? '…' : ''}`
                        : '',
                ].filter(Boolean).join('\n'),
                ephemeral: true,
            });
        }

        const TASK_ORDER = { WATCH_VIDEO: 0, WATCH_VIDEO_ON_MOBILE: 1, PLAY_ON_DESKTOP: 2, STREAM_ON_DESKTOP: 3, PLAY_ACTIVITY: 4, PLAY_ON_XBOX: 5, PLAY_ON_PLAYSTATION: 6 };
        const quests = pool.sort((a, b) => {
            const ia = extractQuestInfo(a);
            const ib = extractQuestInfo(b);
            const secA = (ia.minutes || 0) * 60;
            const secB = (ib.minutes || 0) * 60;
            if (secA !== secB) return secA - secB;
            return (TASK_ORDER[ia.taskName] ?? 9) - (TASK_ORDER[ib.taskName] ?? 9);
        });

        const cooldown = state.isVipMode ? COOLDOWN_VIP : COOLDOWN_NORMAL;
        const eta = estimateQueueTime(quests, cooldown);
        const modeLabel = mode === 'video' ? 'فيديو' : mode === 'play' ? 'ألعاب' : 'الكل';

        // احفظ القائمة المؤقتة للتأكيد
        state.pendingAutoQuests = quests;
        state.pendingAutoMode = mode;
        state.pendingManualSkipped = manualSkipped.length;

        const lines = quests.slice(0, 20).map((q, idx) => {
            const info = extractQuestInfo(q);
            const mins = info.minutes || '?';
            return `**${idx + 1}.** ${info.questName} — ⏱ **${mins}m** · ${info.taskLabel || info.taskName || ''}`;
        });
        if (quests.length > 20) lines.push(`… +${quests.length - 20} مهمة`);

        const confirmRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('quest_auto_confirm').setLabel('ابدأ Auto All').setStyle(ButtonStyle.Success).setEmoji('⚡'),
            new ButtonBuilder().setCustomId('quest_auto_cancel').setLabel('إلغاء').setStyle(ButtonStyle.Secondary).setEmoji('❌'),
        );

        return interaction.reply({
            content: [
                `📋 **بانل Auto All — ${modeLabel}**`,
                `عدد المهام: **${quests.length}** · الوقت التقريبي: **${eta.label}**`,
                manualSkipped.length ? `✋ تم استبعاد ${manualSkipped.length} يدوية` : '',
                '',
                ...lines,
                '',
                'اضغط **ابدأ Auto All** للمتابعة، أو إلغاء.',
            ].filter(Boolean).join('\n'),
            components: [confirmRow],
            ephemeral: true,
        });
    }

    // إلغاء بانل Auto All
    if (interaction.isButton() && interaction.customId === 'quest_auto_cancel') {
        if (state) {
            state.pendingAutoQuests = null;
            state.pendingAutoMode = null;
        }
        return interaction.update({ content: '❌ تم إلغاء Auto All.', components: [] });
    }

    // تأكيد وتشغيل Auto All
    if (interaction.isButton() && interaction.customId === 'quest_auto_confirm') {
        if (!state || !state.isVipMode) {
            return interaction.reply({ content: t(lang, 'vip_only'), ephemeral: true });
        }
        if (state.isRunning) {
            return interaction.reply({ content: t(lang, 'only_one_running'), ephemeral: true });
        }
        const quests = state.pendingAutoQuests || [];
        const mode = state.pendingAutoMode || 'all';
        if (!quests.length) {
            return interaction.reply({ content: '📭 ما في قائمة مهام مؤكدة. افتح Auto All من جديد.', ephemeral: true });
        }

        await interaction.deferUpdate();
        state.isRunning = true;
        state.queueMode = true;
        const cooldown = state.isVipMode ? COOLDOWN_VIP : COOLDOWN_NORMAL;
        const skippedManualCount = state.pendingManualSkipped || 0;
        const eta = estimateQueueTime(quests, cooldown);
        const modeLabel = mode === 'video' ? 'فيديو' : mode === 'play' ? 'ألعاب' : 'الكل';
        let okCount = 0;
        let failCount = 0;
        const okNames = [];
        const failNames = [];
        const maxRateLimitWaits = 5;
        let rateLimitWaits = 0;

        // احفظ الطابور في الداتابيس (يكمل بعد ريستارت)
        try {
            saveActiveQueue(userId, {
                token: state.token,
                mode,
                quests,
                currentIndex: 0,
                okCount: 0,
                failCount: 0,
                okNames: [],
                failNames: [],
                status: 'running',
            });
        } catch (e) {
            console.error('[Queue] save failed:', e.message);
        }

        for (let i = 0; i < quests.length; i++) {
            if (!state.isRunning) break;
            const q = quests[i];
            const info = extractQuestInfo(q);
            state.qId = q.id;
            state.qName = info.questName;
            state.questConfig = q.config || {};
            state.selectedQuest = q;

            try {
                await interaction.editReply({
                    content: [
                        `⚡ Auto All (**${modeLabel}**) · ${quests.length} مهمة · ⏱ ${eta.label}`,
                        `[${i + 1}/${quests.length}] **${info.questName}** (${info.minutes || '?'}m)`,
                        `✅ ${okCount} · ❌ ${failCount}` + (skippedManualCount ? ` · ✋ ${skippedManualCount}` : ''),
                        '',
                        '⏹️ اضغط **Stop** لإيقاف هالمهمة والطابور',
                    ].join('\n'),
                    components: [buildStopOnlyButton()],
                });
            } catch { }

            // تأخير بشري قصير قبل بدء كل مهمة في الطابور
            if (i > 0 && state.isRunning) {
                await new Promise(r => setTimeout(r, 1500 + Math.floor(Math.random() * 3500)));
            } else if (i === 0 && state.isRunning) {
                await new Promise(r => setTimeout(r, 800 + Math.floor(Math.random() * 2200)));
            }

            let ok = await solveQuest({
                interaction,
                userId,
                token: state.token,
                qId: q.id,
                qName: info.questName,
                questConfig: {
                    ...(q.config || {}),
                    traffic_metadata_raw: q.traffic_metadata_raw ?? (q.config && q.config.traffic_metadata_raw),
                    traffic_metadata_sealed: q.traffic_metadata_sealed ?? (q.config && q.config.traffic_metadata_sealed),
                    _questRoot: q,
                },
                speedMode: 'normal',
                sendClaimReminder: false,
                isVip: true,
            });

            // Rate limit → ينتظر لين ينفك ويكمل لحاله
            while (typeof ok === 'string' && ok.startsWith('RATE_LIMITED') && state.isRunning) {
                rateLimitWaits++;
                if (rateLimitWaits > maxRateLimitWaits) {
                    failCount++;
                    failNames.push(`${info.questName} (rate limit)`);
                    try {
                        await interaction.editReply({
                            content: [
                                '⛔ **بلعت Rate Limit كثير** — وقفنا الطابور بعد عدة محاولات',
                                `✅ ${okCount} · ❌ ${failCount}`,
                                'جرب بعد كم دقيقة `/vip-quest`',
                            ].join('\n'),
                            components: [buildStopOnlyButton()],
                        });
                    } catch { }
                    state.isRunning = false;
                    break;
                }
                const parts = ok.split(':');
                // انتظار أطول من اللي ديسكورد يطلبه + تباين بشري
                const baseRetry = Math.max(120, Math.ceil((parseInt(parts[1], 10) || 120) * 1.5));
                const retrySec = Math.round(baseRetry * (1.05 + Math.random() * 0.35)); // +5% إلى +40%
                try {
                    await interaction.editReply({
                        content: [
                            '⛔ **بلعت Rate Limit**',
                            `⏳ بننتظر تقريباً **${Math.ceil(retrySec / 60)} دقائق** لين ينفك...`,
                            `بعدين البوت يكمل لحاله على **${info.questName}**`,
                            `✅ ${okCount} · ❌ ${failCount}`,
                            '',
                            '⏹️ Stop يلغي الانتظار والطابور',
                        ].join('\n'),
                        components: [buildStopOnlyButton()],
                    });
                } catch { }
                const cont = await waitEnrollmentBlock(interaction, state, retrySec, lang);
                if (!cont) break;
                try {
                    await interaction.editReply({
                        content: `🔄 انفك الـ Rate Limit — نكمل **${info.questName}**...\n✅ ${okCount} · ❌ ${failCount}`,
                        components: [buildStopOnlyButton()],
                    });
                } catch { }
                ok = await solveQuest({
                    interaction,
                    userId,
                    token: state.token,
                    qId: q.id,
                    qName: info.questName,
                    questConfig: {
                        ...(q.config || {}),
                        traffic_metadata_raw: q.traffic_metadata_raw ?? (q.config && q.config.traffic_metadata_raw),
                        traffic_metadata_sealed: q.traffic_metadata_sealed ?? (q.config && q.config.traffic_metadata_sealed),
                        _questRoot: q,
                    },
                    speedMode: 'normal',
                    sendClaimReminder: false,
                    isVip: true,
                });
            }

            if (!state.isRunning) break;

            if (typeof ok === 'string' && ok.startsWith('RATE_LIMITED')) {
                failCount++;
                failNames.push(`${info.questName} (rate limit)`);
                break;
            }

            if (ok) {
                okCount++;
                okNames.push(info.questName);
            } else {
                failCount++;
                failNames.push(info.questName);
            }

            // حفظ التقدم في الداتابيس بعد كل مهمة
            try {
                updateActiveQueue(userId, {
                    currentIndex: i + 1,
                    okCount,
                    failCount,
                    okNames,
                    failNames,
                    status: state.isRunning ? 'running' : 'stopped',
                });
            } catch (e) {
                console.error('[Queue] update failed:', e.message);
            }

            if (!state.isRunning) break;

            if (i < quests.length - 1) {
                const nextInfo = extractQuestInfo(quests[i + 1]);
                // كولداون بشري متغير بين المهام (بدل رقم ثابت)
                let waitSec = humanCooldownSec(cooldown, {
                    variancePct: 0.25,
                    longBreakChance: 0.20,
                    longBreakMin: 100,
                    longBreakMax: 320,
                    minSec: 200,
                });
                // بعد كل 2–3 مهام ناجحة: احتمال راحة أطول (أسلوب بشري)
                if (okCount > 0 && okCount % (2 + (okCount % 2)) === 0) {
                    const extra = 120 + Math.floor(Math.random() * 200); // +2–5 دقائق عشوائي
                    waitSec += extra;
                    try {
                        await interaction.editReply({
                            content: [
                                `⏸️ راحة إضافية بعد **${okCount}** مهام ناجحة`,
                                `⏳ انتظار تقريباً **${Math.ceil(waitSec / 60)} دقائق** قبل **${nextInfo.questName}**`,
                                'عشان نقلل احتمال Rate Limit ونبدو بشري أكثر',
                                '',
                                '⏹️ Stop يلغي الانتظار والطابور',
                            ].join('\n'),
                            components: [buildStopOnlyButton()],
                        });
                    } catch { }
                }
                const cont = await waitQuestCooldown(interaction, state, nextInfo.questName, waitSec, lang);
                if (!cont) break;

                // تدوير بصمة العميل بين المهام (إخفاء النمط الثابت)
                if (state.isRunning && state.token) {
                    try {
                        // كل مهمة أو مهمتين: تدوير session ids
                        // كل 3–4 مهام: إعادة توليد بصمة كاملة (OS/UA مختلف)
                        if (okCount > 0 && okCount % (3 + (okCount % 2)) === 0) {
                            resetFingerprint(state.token);
                        } else {
                            rotateSessionIds(state.token);
                        }
                    } catch { }
                }

                // تأخير بشري قصير قبل بدء المهمة الجاية (كأن الشخص اختارها يدوياً)
                if (state.isRunning) {
                    const preStart = 2500 + Math.floor(Math.random() * 6000);
                    await new Promise(r => setTimeout(r, preStart));
                }
            }
        }

        const wasStopped = !state.isRunning;
        state.isRunning = false;
        state.queueMode = false;

        // امسح الطابور من الداتابيس لما يخلص أو يتوقف + حرر البروكسي
        try {
            deleteActiveQueue(userId);
        } catch (e) {
            console.error('[Queue] delete failed:', e.message);
        }
        try {
        } catch (e) {
        }

        const fmtList = (arr, limit = 8) => {
            if (!arr.length) return '—';
            const shown = arr.slice(0, limit).map(n => `• ${n}`);
            if (arr.length > limit) shown.push(`• … +${arr.length - limit}`);
            return shown.join('\n');
        };

        try {
            await interaction.editReply({
                content: [
                    wasStopped
                        ? `⏹️ **Auto All توقف** (${modeLabel})`
                        : `${EMOJIES.success} **Auto All خلص** (${modeLabel})`,
                    `✅ نجح: **${okCount}**`,
                    okNames.length ? fmtList(okNames) : null,
                    `❌ فشل/تخطي: **${failCount}**`,
                    failNames.length ? fmtList(failNames) : null,
                    skippedManualCount
                        ? `✋ يدوي مستبعد: **${skippedManualCount}** (Join/Collect/إنجاز — سوّها بنفسك)`
                        : null,
                    rateLimitWaits ? `⏳ مرات انتظار الحظر: ${rateLimitWaits}` : null,
                ].filter(Boolean).join('\n'),
                components: [],
            });
        } catch { }

        const finishedUser = interaction.user;
        if (okCount > 0 && shouldSendClaimReminder(finishedUser.id)) {
            markClaimReminderSent(finishedUser.id);
            setTimeout(async () => {
                try {
                    await finishedUser.send({
                        content: [
                            `${EMOJIES.quest} **تذكير الاستلام (VIP)**`,
                            `Auto All: ✅ ${okCount} · ❌ ${failCount}`,
                            `استلم من: https://discord.com/quest-home`,
                        ].join('\n'),
                    });
                } catch { }
            }, 3 * 60 * 1000);
        }

        return true;
    }

    // Select menu
    if (interaction.isStringSelectMenu() && interaction.customId === 'quest_select') {
        if (!state) {
            return interaction.reply({ content: t(lang, 'error') + ' (no session)', ephemeral: true });
        }
        if (state.isRunning) {
            return interaction.reply({ content: t(lang, 'only_one_running'), ephemeral: true });
        }

        // cooldown بين المهام اليدوية
        const manualCooldownSec = COOLDOWN_NORMAL;
        const sinceLast = Date.now() - (state.lastFinishedAt || 0);
        if (state.lastFinishedAt && sinceLast < manualCooldownSec * 1000) {
            const remain = Math.ceil((manualCooldownSec * 1000 - sinceLast) / 1000);
            return interaction.reply({
                content: `⏳ انتظر **${remain} ثانية** قبل ما تبدأ مهمة يدوية ثانية (cooldown ${manualCooldownSec}s).`,
                ephemeral: true,
            });
        }

        const qId = interaction.values[0];
        const quest = state.allQuests.find(q => String(q.id) === String(qId) || String(q.config && q.config.id) === String(qId));
        if (!quest) {
            return interaction.reply({ content: t(lang, 'error') + ' (quest not found)', ephemeral: true });
        }
        if (!quest.id && quest.config && quest.config.id) quest.id = quest.config.id;

        await interaction.deferUpdate();

        const info = extractQuestInfo(quest);
        state.isRunning = true;
        state.queueMode = false;
        state.qId = qId;
        state.qName = info.questName;
        state.questConfig = quest.config || {};
        state.selectedQuest = quest;

        try {
            await interaction.editReply({
                content: `▶️ Starting **${info.questName}** ...`,
                components: [buildControlButtons(state.isVipMode)],
            });
        } catch { }

        // عادي: تذكير بعد كل مهمة | VIP مهمة واحدة: تذكير بعد هالمهمة
        await solveQuest({
            interaction,
            userId,
            token: state.token,
            qId,
            qName: info.questName,
            questConfig: {
                ...(quest.config || {}),
                traffic_metadata_raw: quest.traffic_metadata_raw ?? (quest.config && quest.config.traffic_metadata_raw),
                traffic_metadata_sealed: quest.traffic_metadata_sealed ?? (quest.config && quest.config.traffic_metadata_sealed),
                _questRoot: quest,
            },
            speedMode: state.isVipMode ? 'fast' : 'normal',
            sendClaimReminder: true,
            isVip: !!state.isVipMode,
        });

        state.isRunning = false;
        state.lastFinishedAt = Date.now();
        return;
    }

    return false;
}

// ─── /my-quests ──────────────────────────────────────────────────────────────
async function handleMyQuests(client, interaction) {
    if (await requireStart(client, interaction)) return;
    if (await requireStarter(client, interaction)) return;

    const lang = getLanguage(interaction.user.id);
    let token = interaction.options.getString('token');
    if (!token) {
        const row = getToken(interaction.user.id);
        token = row && row.token;
    }
    if (!token) {
        return interaction.reply({
            content: '❌ حط التوكن مع الأمر:\n`/my-quests token:YOUR_TOKEN`\nأو احفظه أولاً عبر `/script`.',
            ephemeral: true,
        });
    }

    await interaction.deferReply({ ephemeral: true });

    const verified = await verifyToken(token);
    if (!verified.ok) {
        return interaction.editReply({
            content: '❌ التوكن غير صالح أو منتهي. تأكد منه وحاول مرة ثانية.',
        });
    }

    const accountLabel = verified.user.display;
    const result = await fetchActiveQuests(token);
    if (!result.ok) {
        return interaction.editReply({
            content: `❌ فشل جلب المهام (status ${result.status}). جرب لاحقاً.`,
        });
    }

    const quests = result.quests || [];
    if (!quests.length) {
        return interaction.editReply({
            content: [
                `🔑 **الحساب:** **${accountLabel}**`,
                '📭 ما في مهام ناقصة حالياً على حسابك.',
                result.excludedCount ? `🚫 مستبعد: ${result.excludedCount}` : null,
            ].filter(Boolean).join('\n'),
        });
    }

    const auto = [];
    const manual = [];
    for (const q of quests) {
        const info = extractQuestInfo(q);
        const line = `• **${info.questName}** — ⏱ **${info.minutes || '?'}m** · ${info.taskLabel || info.taskName || ''}`;
        if (info.isManual) manual.push(line);
        else auto.push(line);
    }

    const lines = [
        `🔑 **الحساب:** **${accountLabel}**`,
        `🎯 **المهام الناقصة: ${quests.length}**`,
        result.excludedCount ? `🚫 مستبعد لهذا الحساب: ${result.excludedCount}` : null,
        '',
    ];
    if (auto.length) {
        lines.push(`✅ **أوتوماتيك (${auto.length}):**`);
        lines.push(...auto.slice(0, 20));
        if (auto.length > 20) lines.push(`… +${auto.length - 20}`);
        lines.push('');
    }
    if (manual.length) {
        lines.push(`✋ **يدوي (${manual.length}):**`);
        lines.push(...manual.slice(0, 15));
        if (manual.length > 15) lines.push(`… +${manual.length - 15}`);
    }

    // Discord message limit ~2000
    let content = lines.filter(Boolean).join('\n');
    if (content.length > 1900) content = content.slice(0, 1890) + '\n…';

    return interaction.editReply({ content });
}

/**
 * استكمال طوابير Auto All بعد إعادة تشغيل البوت
 * التقدّم يُرسل بالخاص لأن رسالة التفاعل الأصلية تكون منتهية
 */
async function resumeRunningQueues(client) {
    let queues = [];
    try {
        queues = getRunningQueues() || [];
    } catch (e) {
        console.error('[Queue] getRunningQueues failed:', e.message);
        return;
    }
    if (!queues.length) {
        console.log('[Queue] No running queues to resume.');
        return;
    }
    console.log(`[Queue] Resuming ${queues.length} queue(s)...`);

    for (const qrow of queues) {
        const userId = String(qrow.user_id);
        const token = qrow.token;
        const quests = qrow.quests || [];
        let startIndex = Math.max(0, Number(qrow.current_index) || 0);
        let okCount = Number(qrow.ok_count) || 0;
        let failCount = Number(qrow.fail_count) || 0;
        let okNames = Array.isArray(qrow.okNames) ? [...qrow.okNames] : [];
        let failNames = Array.isArray(qrow.failNames) ? [...qrow.failNames] : [];
        const mode = qrow.mode || 'all';
        const modeLabel = mode === 'video' ? 'فيديو' : mode === 'play' ? 'ألعاب' : 'الكل';

        if (!token || !quests.length || startIndex >= quests.length) {
            try { deleteActiveQueue(userId); } catch { }
            continue;
        }

        let user;
        try {
            user = await client.users.fetch(userId);
        } catch (e) {
            console.error(`[Queue] Cannot fetch user ${userId}:`, e.message);
            try { deleteActiveQueue(userId); } catch { }
            continue;
        }

        // منع تشغيل مزدوج
        const existing = userQuestState.get(userId);
        if (existing && existing.isRunning) {
            console.log(`[Queue] Skip resume for ${userId} — already running in memory`);
            continue;
        }

        const state = {
            token,
            allQuests: quests,
            isRunning: true,
            queueMode: true,
            isVipMode: true,
            qId: null,
            qName: null,
            questConfig: null,
            selectedQuest: null,
            lastFinishedAt: 0,
            resumed: true,
        };
        userQuestState.set(userId, state);

        const fakeInteraction = {
            user,
            editReply: async () => {},
            followUp: async () => {},
            deferUpdate: async () => {},
        };

        try {
            await user.send({
                content: [
                    '🔄 **البوت انعاد تشغيله** — نكمّل طابور Auto All من وين وقف.',
                    `النوع: **${modeLabel}** · باقي من مهمة **${startIndex + 1}** / ${quests.length}`,
                    `✅ ${okCount} · ❌ ${failCount}`,
                    'التقدّم راح يجي بالخاص. عشان توقف: شغّل `/vip-quest` واضغط Stop (أو انتظر يخلص).',
                ].join('\n'),
            });
        } catch (e) {
            console.error(`[Queue] DM failed for ${userId}:`, e.message);
            try { deleteActiveQueue(userId); } catch { }
            state.isRunning = false;
            continue;
        }

        // تشغيل باقي المهام بدون انتظار الـ interaction الأصلي
        (async () => {
            const cooldown = COOLDOWN_VIP;
            let rateLimitWaits = 0;
            const maxRateLimitWaits = 5;

            for (let i = startIndex; i < quests.length; i++) {
                if (!state.isRunning) break;
                const q = quests[i];
                if (!q || !q.id) continue;
                const info = extractQuestInfo(q);
                state.qId = q.id;
                state.qName = info.questName;
                state.questConfig = q.config || {};
                state.selectedQuest = q;

                try {
                    await user.send({
                        content: `⚡ Resume Auto All (**${modeLabel}**) [${i + 1}/${quests.length}]\n**${info.questName}** (${info.minutes || '?'}m)\n✅ ${okCount} · ❌ ${failCount}`,
                    });
                } catch { }

                let ok = await solveQuest({
                    interaction: fakeInteraction,
                    userId,
                    token,
                    qId: q.id,
                    qName: info.questName,
                    questConfig: {
                        ...(q.config || {}),
                        traffic_metadata_raw: q.traffic_metadata_raw ?? (q.config && q.config.traffic_metadata_raw),
                        traffic_metadata_sealed: q.traffic_metadata_sealed ?? (q.config && q.config.traffic_metadata_sealed),
                        _questRoot: q,
                    },
                    speedMode: 'normal',
                    sendClaimReminder: false,
                    isVip: true,
                });

                while (typeof ok === 'string' && ok.startsWith('RATE_LIMITED') && state.isRunning) {
                    rateLimitWaits++;
                    if (rateLimitWaits > maxRateLimitWaits) {
                        failCount++;
                        failNames.push(`${info.questName} (rate limit)`);
                        state.isRunning = false;
                        break;
                    }
                    const parts = ok.split(':');
                    const baseRetry = Math.max(120, parseInt(parts[1], 10) || 120);
                    const retrySec = Math.round(baseRetry * (1.1 + Math.random() * 0.4));
                    try {
                        await user.send({
                            content: `⛔ بلعت Rate Limit — بنتظر تقريباً **${Math.ceil(retrySec / 60)} دقائق** ثم نكمل **${info.questName}**`,
                        });
                    } catch { }
                    const deadline = Date.now() + retrySec * 1000;
                    while (state.isRunning && Date.now() < deadline) {
                        await new Promise(r => setTimeout(r, 1200 + Math.floor(Math.random() * 800)));
                    }
                    if (!state.isRunning) break;
                    ok = await solveQuest({
                        interaction: fakeInteraction,
                        userId,
                        token,
                        qId: q.id,
                        qName: info.questName,
                        questConfig: {
                            ...(q.config || {}),
                            traffic_metadata_raw: q.traffic_metadata_raw ?? (q.config && q.config.traffic_metadata_raw),
                            traffic_metadata_sealed: q.traffic_metadata_sealed ?? (q.config && q.config.traffic_metadata_sealed),
                            _questRoot: q,
                        },
                        speedMode: 'normal',
                        sendClaimReminder: false,
                        isVip: true,
                    });
                }

                if (!state.isRunning) break;

                if (typeof ok === 'string' && ok.startsWith('RATE_LIMITED')) {
                    failCount++;
                    failNames.push(`${info.questName} (rate limit)`);
                    break;
                }

                if (ok) {
                    okCount++;
                    okNames.push(info.questName);
                } else {
                    failCount++;
                    failNames.push(info.questName);
                }

                try {
                    updateActiveQueue(userId, {
                        currentIndex: i + 1,
                        okCount,
                        failCount,
                        okNames,
                        failNames,
                        status: state.isRunning ? 'running' : 'stopped',
                    });
                } catch { }

                if (!state.isRunning) break;

                if (i < quests.length - 1) {
                    // كولداون بشري متغير عند استكمال الطابور بعد ريستارت
                    const waitSec = humanCooldownSec(cooldown, {
                        variancePct: 0.25,
                        longBreakChance: 0.18,
                        longBreakMin: 90,
                        longBreakMax: 280,
                        minSec: 200,
                    });
                    const until = Date.now() + waitSec * 1000;
                    while (state.isRunning && Date.now() < until) {
                        await new Promise(r => setTimeout(r, 1500 + Math.floor(Math.random() * 1000)));
                    }
                    // تدوير بصمة العميل بين المهام
                    if (state.isRunning && token) {
                        try {
                            if (okCount > 0 && okCount % 3 === 0) resetFingerprint(token);
                            else rotateSessionIds(token);
                        } catch { }
                    }
                    // تأخير قصير قبل المهمة الجاية
                    if (state.isRunning) {
                        await new Promise(r => setTimeout(r, 2000 + Math.floor(Math.random() * 5000)));
                    }
                }
            }

            state.isRunning = false;
            state.queueMode = false;
            try { deleteActiveQueue(userId); } catch { }

            try {
                await user.send({
                    content: [
                        `${EMOJIES.success} **انتهى استكمال Auto All** (${modeLabel})`,
                        `✅ نجح: **${okCount}**`,
                        okNames.length ? okNames.slice(0, 8).map(n => `• ${n}`).join('\n') : null,
                        `❌ فشل: **${failCount}**`,
                        failNames.length ? failNames.slice(0, 8).map(n => `• ${n}`).join('\n') : null,
                    ].filter(Boolean).join('\n'),
                });
            } catch { }
        })().catch(err => {
            console.error(`[Queue] Resume error for ${userId}:`, err.message);
            try { deleteActiveQueue(userId); } catch { }
            const st = userQuestState.get(userId);
            if (st) st.isRunning = false;
        });
    }
}

module.exports = {
    data: [
        new SlashCommandBuilder()
            .setName('quest')
            .setDescription('Quests (Normal) / المهام للعاديين')
            .addStringOption(opt =>
                opt.setName('token').setDescription('Your Discord User Token').setRequired(false)
            )
            .setDMPermission(true),
        new SlashCommandBuilder()
            .setName('vip-quest')
            .setDescription('Quests (VIP/Starter) — server only')
            .addStringOption(opt =>
                opt.setName('token').setDescription('Your Discord User Token').setRequired(false)
            )
            .setDMPermission(true),
        // /claim temporarily disabled
        new SlashCommandBuilder()
            .setName('stats')
            .setDescription('Your stats / إحصائياتك')
            .setDMPermission(true),
        new SlashCommandBuilder()
            .setName('my-quests')
            .setDescription('Show your incomplete quests / عرض مهامك الناقصة')
            .addStringOption(opt =>
                opt.setName('token').setDescription('Your Discord User Token').setRequired(false)
            )
            .setDMPermission(true),
        new SlashCommandBuilder()
            .setName('quest-room')
            .setDescription('Set channel for new quest posts (Starter)')
            .addChannelOption(opt =>
                opt.setName('channel').setDescription('Channel to post new quests').setRequired(true)
            )
            .setDMPermission(false),
    ],
    handleQuest,
    handleVipQuest,
    handleClaim,
    handleStats,
    handleMyQuests,
    handleQuestRoom,
    handleQuestInteraction,
    resumeRunningQueues,
    userQuestState,
    COOLDOWN_NORMAL,
    COOLDOWN_VIP,
};
