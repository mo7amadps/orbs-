/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
/**
 * بروكسي للطلبات إلى Discord API
 * الهدف: الطلبات تطلع من IP سكني قريب من المستخدم بدل IP سيرفر Railway
 * صيغة البروكسي: http://user:pass@host:port  أو  http://host:port
 *                 socks5://user:pass@host:port
 */

let HttpsProxyAgent = null;
let SocksProxyAgent = null;

try {
    ({ HttpsProxyAgent } = require('https-proxy-agent'));
} catch {
    console.warn('[Proxy] https-proxy-agent not installed — HTTP proxies disabled');
}
try {
    ({ SocksProxyAgent } = require('socks-proxy-agent'));
} catch {
    // اختياري
}

// cache agents per URL
const agentCache = new Map();

function normalizeProxyUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let u = raw.trim().replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (!u) return null;
    // لو كتب host:port بدون protocol
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
        u = 'http://' + u;
    }
    try {
        const parsed = new URL(u);
        if (!parsed.hostname) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

function getAgentForUrl(proxyUrl) {
    const normalized = normalizeProxyUrl(proxyUrl);
    if (!normalized) return null;

    if (agentCache.has(normalized)) return agentCache.get(normalized);

    let agent = null;
    try {
        if (/^socks/i.test(normalized)) {
            if (!SocksProxyAgent) {
                console.warn('[Proxy] socks-proxy-agent missing for', normalized.slice(0, 30));
                return null;
            }
            agent = new SocksProxyAgent(normalized);
        } else {
            if (!HttpsProxyAgent) {
                console.warn('[Proxy] https-proxy-agent missing');
                return null;
            }
            agent = new HttpsProxyAgent(normalized);
        }
        agentCache.set(normalized, agent);
        return agent;
    } catch (err) {
        console.error('[Proxy] agent create failed:', err.message);
        return null;
    }
}

/**
 * يختار بروكسي للمستخدم:
 * 1) بروكسي محفوظ للمستخدم في الداتابيس
 * 2) PROXY_URL / DISCORD_PROXY_URL من البيئة (للكل)
 */
function resolveProxyUrl(userId) {
    try {
        const { getUserProxyUrl } = require('../database/db');
        if (userId) {
            const userProxy = getUserProxyUrl(String(userId));
            if (userProxy) return normalizeProxyUrl(userProxy);
        }
    } catch { }

    const envProxy = process.env.PROXY_URL || process.env.DISCORD_PROXY_URL || process.env.HTTPS_PROXY || '';
    return normalizeProxyUrl(envProxy);
}

function getFetchAgent(userId) {
    const url = resolveProxyUrl(userId);
    if (!url) return null;
    return getAgentForUrl(url);
}

function clearAgentCache() {
    agentCache.clear();
}

module.exports = {
    normalizeProxyUrl,
    getAgentForUrl,
    resolveProxyUrl,
    getFetchAgent,
    clearAgentCache,
};
