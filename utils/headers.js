/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
const { v4: uuidv4 } = require('uuid');
const { Buffer } = require('buffer');

/**
 * ملفات عميل ديسكورد واقعية — تُختار عشوائياً
 * Windows + macOS (الأكثر شيوعاً)
 */
const CLIENT_PROFILES = [
    // Windows
    {
        os: 'Windows',
        os_version: '10.0.19045',
        os_sdk_version: '19045',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9215',
        chrome: '138.0.7204.251',
        electron: '37.6.0',
        client_build_number: 471091,
        native_build_number: 72186,
        sec_ch_ua_platform: '"Windows"',
        nt: '10.0',
    },
    {
        os: 'Windows',
        os_version: '10.0.22631',
        os_sdk_version: '22631',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9208',
        chrome: '138.0.7204.183',
        electron: '37.3.0',
        client_build_number: 469820,
        native_build_number: 71840,
        sec_ch_ua_platform: '"Windows"',
        nt: '10.0',
    },
    {
        os: 'Windows',
        os_version: '10.0.26100',
        os_sdk_version: '26100',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9220',
        chrome: '138.0.7204.251',
        electron: '37.6.0',
        client_build_number: 472340,
        native_build_number: 72410,
        sec_ch_ua_platform: '"Windows"',
        nt: '10.0',
    },
    {
        os: 'Windows',
        os_version: '10.0.19045',
        os_sdk_version: '19045',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9188',
        chrome: '136.0.7103.149',
        electron: '36.4.0',
        client_build_number: 466102,
        native_build_number: 70990,
        sec_ch_ua_platform: '"Windows"',
        nt: '10.0',
    },
    {
        os: 'Windows',
        os_version: '10.0.22621',
        os_sdk_version: '22621',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9199',
        chrome: '136.0.7103.149',
        electron: '36.4.0',
        client_build_number: 467512,
        native_build_number: 71205,
        sec_ch_ua_platform: '"Windows"',
        nt: '10.0',
    },
    // macOS
    {
        os: 'Mac OS X',
        os_version: '14.5.0',
        os_sdk_version: '23F79',
        os_arch: 'arm64',
        app_arch: 'arm64',
        client_version: '1.0.9215',
        chrome: '138.0.7204.251',
        electron: '37.6.0',
        client_build_number: 471091,
        native_build_number: 72186,
        sec_ch_ua_platform: '"macOS"',
        nt: null,
        mac_ua: true,
    },
    {
        os: 'Mac OS X',
        os_version: '13.6.7',
        os_sdk_version: '22G720',
        os_arch: 'x64',
        app_arch: 'x64',
        client_version: '1.0.9208',
        chrome: '138.0.7204.183',
        electron: '37.3.0',
        client_build_number: 469820,
        native_build_number: 71840,
        sec_ch_ua_platform: '"macOS"',
        nt: null,
        mac_ua: true,
    },
    {
        os: 'Mac OS X',
        os_version: '15.1.0',
        os_sdk_version: '24B83',
        os_arch: 'arm64',
        app_arch: 'arm64',
        client_version: '1.0.9220',
        chrome: '138.0.7204.251',
        electron: '37.6.0',
        client_build_number: 472340,
        native_build_number: 72410,
        sec_ch_ua_platform: '"macOS"',
        nt: null,
        mac_ua: true,
    },
];

const LOCALES = [
    { locale: 'en-US', timezone: 'America/New_York', accept: 'en-US,en;q=0.9' },
    { locale: 'en-US', timezone: 'America/Chicago', accept: 'en-US,en;q=0.9' },
    { locale: 'en-US', timezone: 'America/Los_Angeles', accept: 'en-US,en;q=0.9' },
    { locale: 'en-US', timezone: 'America/Denver', accept: 'en-US,en;q=0.9' },
    { locale: 'en-GB', timezone: 'Europe/London', accept: 'en-GB,en;q=0.9' },
    { locale: 'en-GB', timezone: 'Europe/Dublin', accept: 'en-GB,en-US;q=0.9,en;q=0.8' },
    { locale: 'ar', timezone: 'Asia/Riyadh', accept: 'ar,en-US;q=0.9,en;q=0.8' },
    { locale: 'ar', timezone: 'Asia/Dubai', accept: 'ar,en-US;q=0.9,en;q=0.8' },
    { locale: 'ar', timezone: 'Asia/Kuwait', accept: 'ar,en;q=0.9' },
    { locale: 'en-US', timezone: 'Asia/Riyadh', accept: 'en-US,en;q=0.9,ar;q=0.8' },
    { locale: 'en-US', timezone: 'Europe/Berlin', accept: 'en-US,en;q=0.9,de;q=0.8' },
    { locale: 'fr', timezone: 'Europe/Paris', accept: 'fr-FR,fr;q=0.9,en;q=0.8' },
];

const REFERERS = [
    'https://discord.com/channels/@me',
    'https://discord.com/channels/@me',
    'https://discord.com/quest-home',
    'https://discord.com/discovery/quests',
    'https://discord.com/channels/@me',
    'https://discord.com/store',
];

// بصمة لكل توكن خلال الجلسة
const sessionFingerprints = new Map();

function tokenKey(token) {
    if (!token || typeof token !== 'string') return 'default';
    return token.slice(0, 12) + ':' + token.slice(-8);
}

function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

function buildUserAgent(profile) {
    if (profile.mac_ua) {
        // Discord macOS UA
        return `Mozilla/5.0 (Macintosh; Intel Mac OS X ${profile.os_version.replace(/\./g, '_')}) AppleWebKit/537.36 (KHTML, like Gecko) discord/${profile.client_version} Chrome/${profile.chrome} Electron/${profile.electron} Safari/537.36`;
    }
    return `Mozilla/5.0 (Windows NT ${profile.nt || '10.0'}; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/${profile.client_version} Chrome/${profile.chrome} Electron/${profile.electron} Safari/537.36`;
}

function createFingerprint() {
    const profile = pick(CLIENT_PROFILES);
    const loc = pick(LOCALES);
    const ua = buildUserAgent(profile);

    return {
        profile,
        locale: loc.locale,
        timezone: loc.timezone,
        acceptLanguage: loc.accept,
        userAgent: ua,
        client_launch_id: uuidv4(),
        launch_signature: uuidv4(),
        client_heartbeat_session_id: uuidv4(),
        // رقم بناء native يتذبذب قليلاً أحياناً بين التحديثات
        native_jitter: Math.floor(Math.random() * 40) - 20,
        createdAt: Date.now(),
        requestCount: 0,
    };
}

function getOrCreateFingerprint(token) {
    const key = tokenKey(token);
    let fp = sessionFingerprints.get(key);
    if (fp) return fp;

    fp = createFingerprint();
    sessionFingerprints.set(key, fp);

    // تنظيف بعد 90 دقيقة
    setTimeout(() => {
        const cur = sessionFingerprints.get(key);
        if (cur && cur.createdAt === fp.createdAt) sessionFingerprints.delete(key);
    }, 90 * 60 * 1000).unref?.();

    return fp;
}

/**
 * إعادة توليد بصمة كاملة لتوكن (بعد مهمة / بعد 401 / يدوياً)
 */
function resetFingerprint(token) {
    const key = tokenKey(sanitizeToken(token));
    sessionFingerprints.delete(key);
    return getOrCreateFingerprint(sanitizeToken(token));
}

/**
 * تدوير خفيف: يغيّر session ids مع الإبقاء على نفس الـ OS/client
 * مناسب بين المهام في Auto All
 */
function rotateSessionIds(token) {
    const key = tokenKey(sanitizeToken(token));
    const fp = sessionFingerprints.get(key);
    if (!fp) return getOrCreateFingerprint(sanitizeToken(token));

    fp.client_heartbeat_session_id = uuidv4();
    // أحياناً نغيّر launch_signature كأنه أعاد فتح العميل
    if (Math.random() < 0.35) {
        fp.launch_signature = uuidv4();
        fp.client_launch_id = uuidv4();
    }
    fp.requestCount = 0;
    return fp;
}

function getSuperProperties(fp) {
    const p = fp.profile;
    const appState = Math.random() < 0.80 ? 'focused' : (Math.random() < 0.5 ? 'unfocused' : 'focused');

    const props = {
        os: p.os,
        browser: 'Discord Client',
        release_channel: 'stable',
        client_version: p.client_version,
        os_version: p.os_version,
        os_arch: p.os_arch,
        app_arch: p.app_arch,
        system_locale: fp.locale,
        has_client_mods: false,
        client_launch_id: fp.client_launch_id,
        browser_user_agent: fp.userAgent,
        browser_version: p.electron,
        os_sdk_version: p.os_sdk_version,
        client_build_number: p.client_build_number,
        native_build_number: Math.max(1, p.native_build_number + (fp.native_jitter || 0)),
        client_event_source: null,
        launch_signature: fp.launch_signature,
        client_heartbeat_session_id: fp.client_heartbeat_session_id,
        client_app_state: appState,
    };

    // حقول إضافية تظهر في عملاء أحدث أحياناً
    if (Math.random() < 0.55) {
        props.window_manager = p.os === 'Windows' ? 'Windows' : 'Mac OS X';
    }

    return props;
}

function sanitizeToken(raw) {
    if (raw == null) return '';
    let t = String(raw)
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\r|\n|\t/g, '')
        .trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
        t = t.slice(1, -1).trim();
    }
    if (/^Bearer\s+/i.test(t)) t = t.replace(/^Bearer\s+/i, '').trim();
    if (/^token\s*[:=]\s*/i.test(t)) t = t.replace(/^token\s*[:=]\s*/i, '').trim();
    return t;
}

/**
 * headers ببصمة جلسة + تباين خفيف لكل طلب
 */
function getHeaders(token) {
    const clean = sanitizeToken(token);
    const fp = getOrCreateFingerprint(clean);
    fp.requestCount = (fp.requestCount || 0) + 1;

    // كل ~25–40 طلب: تدوير session heartbeat id (طبيعي مع جلسات طويلة)
    if (fp.requestCount > 0 && fp.requestCount % (25 + Math.floor(Math.random() * 16)) === 0) {
        fp.client_heartbeat_session_id = uuidv4();
    }

    const superProps = Buffer.from(JSON.stringify(getSuperProperties(fp))).toString('base64');
    const referer = pick(REFERERS);
    const chromeMajor = (fp.profile.chrome || '138').split('.')[0];
    const p = fp.profile;

    const headers = {
        Authorization: clean,
        Accept: '*/*',
        'Accept-Language': fp.acceptLanguage || `${fp.locale},en;q=0.9`,
        'Content-Type': 'application/json',
        'User-Agent': fp.userAgent,
        'X-Super-Properties': superProps,
        'X-Discord-Locale': fp.locale,
        'X-Discord-Timezone': fp.timezone,
        'X-Debug-Options': 'bugReporterEnabled',
        Origin: 'https://discord.com',
        Referer: referer,
        'Sec-Ch-Ua': `"Not)A;Brand";v="8", "Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}"`,
        'Sec-Ch-Ua-Mobile': '?0',
        'Sec-Ch-Ua-Platform': p.sec_ch_ua_platform || '"Windows"',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin',
    };

    // تنويع headers اختيارية (ما تكون ثابتة كل طلب)
    if (Math.random() < 0.65) headers.Pragma = 'no-cache';
    if (Math.random() < 0.55) headers.Priority = 'u=1, i';
    if (Math.random() < 0.40) headers['Cache-Control'] = 'no-cache';
    if (Math.random() < 0.25) headers['Accept-Encoding'] = 'gzip, deflate, br';

    return headers;
}

const USER_AGENT = buildUserAgent(CLIENT_PROFILES[0]);

module.exports = {
    getHeaders,
    USER_AGENT,
    sanitizeToken,
    resetFingerprint,
    rotateSessionIds,
};
