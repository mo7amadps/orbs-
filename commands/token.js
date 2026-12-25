/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
const {
    SlashCommandBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    AttachmentBuilder,
} = require('discord.js');
const { getLanguage } = require('../database/db');
const { t } = require('../utils/i18n');
const { requireStarter } = require('../utils/guards');
const path = require('path');
const fs = require('fs');

/** Scripts — محدّثة لـ webpack ديسكورد 2026 (توكن المستخدم فقط) */
const TOKEN_SCRIPTS = {
    // الطريقة الأساسية — تعمل مع webpack الحالي (منتصف/أواخر 2026)
    desktop: "(w=webpackChunkdiscord_app).push([[Symbol()],{},o=>{try{Object.values(o.c).some(e=>e.exports?.setToken&&(w.t=e.exports.getToken()))}catch{}}]),console.log('%cToken:','font-size:14px;color:#57F287'),console.log(w.t),w.t",
    // بديل إذا الأولى فشلت
    desktop_alt: "(()=>{let t;webpackChunkdiscord_app.push([[Math.random()],{},e=>{for(const i in e.c){const x=e.c[i];try{if(x?.exports?.getToken){t=x.exports.getToken();break}if(x?.exports?.default?.getToken){t=x.exports.default.getToken();break}for(const k in(x?.exports||{})){const v=x.exports[k];if(v?.getToken&&v[Symbol.toStringTag]!=='IntlMessagesProxy'){t=v.getToken();break}}}catch{}}}]);console.log('%cToken:','font-size:14px;color:#57F287');console.log(t);return t})()",
    android: "(function(){try{let f=document.createElement('iframe');f.style.display='none';document.body.appendChild(f);let raw=f.contentWindow.localStorage.token;let t=raw;try{t=JSON.parse(raw)}catch{}f.remove();if(!t){alert('No token in localStorage — use Network method');return}navigator.clipboard.writeText(t).then(()=>{let n=document.createElement('div');n.innerHTML='<strong>row</strong><br>Token copied!';n.style.cssText='position:fixed;top:20px;left:20px;background:#001f3f;color:#7FDBFF;padding:12px 16px;border-radius:8px;z-index:99999';document.body.appendChild(n);setTimeout(()=>n.remove(),3500)}).catch(()=>prompt('Copy token:',t))}catch(e){alert('Error: '+e)}})();",
    ios: "(function(){try{var i=document.createElement('iframe');i.style.display='none';document.body.appendChild(i);var raw=i.contentWindow.localStorage.token;var t=raw;try{t=JSON.parse(raw)}catch{}i.remove();if(!t){alert('No token — use computer Network method');return}navigator.clipboard.writeText(t).then(function(){var d=document.createElement('div');d.innerHTML='<strong>row</strong><br>Token copied!';Object.assign(d.style,{position:'fixed',top:'10px',left:'10px',background:'#d4edda',color:'#155724',padding:'10px',borderRadius:'5px',zIndex:9999});document.body.appendChild(d);setTimeout(function(){d.remove()},3000)}).catch(function(){prompt('Copy token:',t)})}catch(e){alert('Failed: '+e)}})();",
};

function guideFor(platform) {
    if (platform === 'desktop') {
        return [
            '### 💻 الكمبيوتر — طريقة مضمونة 2026',
            '',
            '**الأفضل (Network — نادراً تنكسر):**',
            '1. افتح [discord.com/app](https://discord.com/app) وسجّل دخولك',
            '2. اضغط `F12` → تبويب **Network**',
            '3. في خانة Filter اكتب: `api`',
            '4. حدّث الصفحة `Ctrl+R` أو افتح أي شات',
            '5. اضغط على أي طلب (مثل `users/@me` أو `science`)',
            '6. **Headers** → **Request Headers** → انسخ قيمة **authorization**',
            '  (هذا هو التوكن — سلسلة طويلة بدون كلمة Bearer)',
            '',
            '**بديل (Console):**',
            '1. نفس الصفحة → تبويب **Console**',
            '2. إذا طلب `allow pasting` اكتبه ثم Enter',
            '3. الصق **الكود 1** تحت → Enter',
            '4. إذا طلع `undefined` جرّب **الكود 2**',
            '',
            '⚠️ بعد النسخ: سكّر التبويب/التطبيق قبل ما تحط التوكن بالبوت (يقلل طرد الجلسة).',
            '',
            'بعدين: `/quest token: التوكن` أو `/vip-quest token: التوكن`',
        ].join('\n');
    }
    if (platform === 'android') {
        return [
            '### 📱 أندرويد',
            '',
            'التطبيق الرسمي **ما فيه** كونسول. استخدم متصفح:',
            '',
            '**الأضمن — Network في Kiwi:**',
            '1. ثبّت **Kiwi Browser**',
            '2. افتح `discord.com/app` وسجّل دخول',
            '3. القائمة `⋮` → **Developer tools**',
            '4. تبويب **Network** → Filter: `api`',
            '5. حدّث الصفحة أو افتح شات',
            '6. اضغط طلب → Headers → **authorization**',
            '',
            '**بديل — Console (أحياناً يشتغل):**',
            'الصق كود الأندرويد تحت في Console',
            '',
            '💡 أسهل مرة واحدة من **الكمبيوتر** (Network) والتوكن يشتغل مع البوت من أي جهاز.',
        ].join('\n');
    }
    if (platform === 'via') {
        return [
            '### 🌐 Via Browser (موصى به — أندرويد)',
            '',
            'أداة **row** الرسمية: محلية، بدون سيرفرات خارجية، ديسكورد فقط.',
            '',
            '**التثبيت:**',
            '1. ثبّت متصفح **Via** + دعم Userscript',
            '2. أضف سكربت من الريبو:',
            'https://github.com/mo7amadps/row-tools',
            '  ملف: `row-token.user.js`',
            '3. افتح https://discord.com/app وسجّل دخول',
            '4. الكونسول → اكتب: `__rowToken()` → Enter',
            '5. التوكن يننسخ — الصقه في `/quest` أو `/vip-quest`',
            '',
            '**رابط مباشر للكود الأساسي:**',
            'https://cdn.jsdelivr.net/gh/mo7amadps/row-tools@main/row-token.js',
            '',
            '📖 شرح أوسع إذا ما فهمت:',
            'https://discord.com/channels/1546826844697919541/1575513726289846292',
            '',
            'إذا فشل الاستخراج: Network → Filter `api` → authorization',
        ].join('\n');
    }
    // ios
    return [
        '### 🍎 آيفون / آيباد',
        '',
        '**موصى به: كمبيوتر** أو عضو يجيب التوكن من Via/PC',
        '1. من لابتوب افتح discord.com/app',
        '2. اتبع **Desktop → Network**',
        '3. انسخ التوكن واستخدمه مع البوت من جوالك',
        '',
        '📖 شرح:',
        'https://discord.com/channels/1546826844697919541/1575513726289846292',
        '',
        'بعد التوكن: `/quest token: ...` أو `/vip-quest token: ...`',
    ].join('\n');
}

async function handleScript(client, interaction) {
    if (await requireStarter(client, interaction)) return;

    await interaction.deferReply({ ephemeral: true });

    const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('script_plat_desktop').setLabel('كمبيوتر / PC').setStyle(ButtonStyle.Primary).setEmoji('💻'),
        new ButtonBuilder().setCustomId('script_plat_via').setLabel('Via (موصى)').setStyle(ButtonStyle.Success).setEmoji('🌐'),
        new ButtonBuilder().setCustomId('script_plat_android').setLabel('أندرويد').setStyle(ButtonStyle.Secondary).setEmoji('📱'),
        new ButtonBuilder().setCustomId('script_plat_ios').setLabel('آيفون').setStyle(ButtonStyle.Secondary).setEmoji('🍎'),
    );

    const content = [
        '### 🔑 كيف تجيب التوكن وتربطه بالبوت؟',
        '',
        'التوكن = مفتاح حسابك. **لا تعطيه لأي شخص**، فقط الصقه في أوامر البوت.',
        '',
        '**باختصار:**',
        '1. اضغط زر منصتك تحت',
        '2. اتبع الخطوات',
        '3. انسخ التوكن → `/quest` أو `/vip-quest`',
        '',
        '🌐 **Via (أندرويد):** الأداة الرسمية row — آمنة ومحلية',
        '💻 **كمبيوتر:** Network أو Console',
        '',
        '📖 شرح مصوّر/تفصيلي إذا ما فهمت:',
        'https://discord.com/channels/1546826844697919541/1575513726289846292',
        '',
        '⚠️ لا تشارك التوكن في الشات العام.',
    ].join('\n');

    const replyOpts = { content, components: [row1] };
    const videoPath = path.join(__dirname, '..', 'video.mp4');
    if (fs.existsSync(videoPath)) {
        replyOpts.files = [new AttachmentBuilder(videoPath, { name: 'how-to-token.mp4' })];
    }

    await interaction.editReply(replyOpts);
}

async function sendPlatformGuide(interaction, platform) {
    const guide = guideFor(platform);
    let codeBlock = '';
    if (platform === 'desktop') {
        codeBlock = [
            '### 📋 الكود 1 (الأحدث 2026)',
            '```js',
            TOKEN_SCRIPTS.desktop,
            '```',
            '',
            '### 📋 الكود 2 (بديل إذا الأول فشل)',
            '```js',
            TOKEN_SCRIPTS.desktop_alt,
            '```',
            '',
            '💡 إذا الاثنين طلعوا undefined → استخدم **Network** من الشرح فوق (أضمن).',
        ].join('\n');
    } else if (platform === 'via') {
        codeBlock = [
            '### 📋 بعد التثبيت على Via',
            'على صفحة discord.com/app في الكونسول:',
            '```js',
            '__rowToken()',
            '```',
            '',
            'الريبو: https://github.com/mo7amadps/row-tools',
        ].join('\n');
    } else {
        const code = TOKEN_SCRIPTS[platform] || '';
        codeBlock = [
            '### 📋 الكود — انسخه كامل',
            '```js',
            code,
            '```',
        ].join('\n');
    }

    const body = [
        guide,
        '',
        codeBlock,
        '',
        '✅ بعد النسخ:',
        '`/quest token: TOKN`',
        '`/vip-quest token: TOKN`',
        '',
        '📖 شرح إضافي:',
        'https://discord.com/channels/1546826844697919541/1575513726289846292',
        '',
        '⚠️ لا تلصق التوكن في شات عام.',
    ].join('\n');

    // Discord message limit ~2000
    if (interaction.replied || interaction.deferred) {
        return interaction.followUp({ content: body.slice(0, 1950), ephemeral: true });
    }
    return interaction.reply({ content: body.slice(0, 1950), ephemeral: true });
}

async function handleTokenInteraction(client, interaction) {
    if (interaction.isButton() && interaction.customId.startsWith('script_plat_')) {
        const platform = interaction.customId.replace('script_plat_', '');
        if (!['android', 'ios', 'desktop', 'via'].includes(platform)) {
            return interaction.reply({ content: '❌ Unknown platform.', ephemeral: true });
        }
        await interaction.deferUpdate().catch(() => {});
        await sendPlatformGuide(interaction, platform);
        return true;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'script_platform_select') {
        const platform = interaction.values[0];
        await sendPlatformGuide(interaction, platform);
        return true;
    }
    return false;
}

async function handleProxy(client, interaction) {
    const { setUserProxyUrl, getUserProxyUrl, clearUserProxyUrl } = require('../database/db');
    const { normalizeProxyUrl, clearAgentCache } = require('../utils/proxy');

    const action = interaction.options.getString('action') || 'status';
    const urlOpt = interaction.options.getString('url');

    if (action === 'status') {
        const current = getUserProxyUrl(interaction.user.id);
        const envProxy = process.env.PROXY_URL || process.env.DISCORD_PROXY_URL || null;
        return interaction.reply({
            content: [
                '🌐 **حالة البروكسي**',
                current ? `• بروكسيك: \`${current.replace(/:[^:@/]+@/, ':****@')}\`` : '• بروكسيك: غير مضبوط',
                envProxy ? `• بروكسي السيرفر (عام): مضبوط` : '• بروكسي السيرفر (عام): غير مضبوط',
                '',
                'البروكسي يخلي طلبات ديسكورد تطلع من IP قريب منك بدل Railway.',
                'بدون بروكسي سكني → غالباً 401 من أول مهمة.',
                '',
                'تعيين: `/proxy action:set url:http://user:pass@host:port`',
                'مسح: `/proxy action:clear`',
            ].join('\n'),
            ephemeral: true,
        });
    }

    if (action === 'clear') {
        clearUserProxyUrl(interaction.user.id);
        try { clearAgentCache(); } catch { }
        return interaction.reply({ content: '✅ تم مسح البروكسي الخاص فيك.', ephemeral: true });
    }

    if (action === 'set') {
        if (!urlOpt) {
            return interaction.reply({
                content: '❌ حط رابط البروكسي:\n`/proxy action:set url:http://user:pass@host:port`',
                ephemeral: true,
            });
        }
        const normalized = normalizeProxyUrl(urlOpt);
        if (!normalized) {
            return interaction.reply({
                content: '❌ رابط البروكسي غير صالح. مثال:\n`http://user:pass@1.2.3.4:8080`\n`socks5://user:pass@1.2.3.4:1080`',
                ephemeral: true,
            });
        }
        setUserProxyUrl(interaction.user.id, normalized);
        try { clearAgentCache(); } catch { }
        return interaction.reply({
            content: [
                '✅ تم حفظ البروكسي.',
                `\`${normalized.replace(/:[^:@/]+@/, ':****@')}\``,
                '',
                'الحين:',
                '1) سكّر ديسكورد (متصفح + تطبيق)',
                '2) جيب توكن جديد من `/script`',
                '3) حطه بالبوت وشغّل المهمة',
            ].join('\n'),
            ephemeral: true,
        });
    }

    return interaction.reply({ content: 'Unknown action.', ephemeral: true });
}

module.exports = {
    data: [
        new SlashCommandBuilder()
            .setName('script')
            .setDescription('How to get your Discord token (step by step) / كيف تجيب التوكن خطوة بخطوة'),
        new SlashCommandBuilder()
            .setName('proxy')
            .setDescription('Set residential proxy for Discord API (fix 401 IP mismatch) / بروكسي ضد طرد التوكن')
            .addStringOption(opt =>
                opt.setName('action')
                    .setDescription('status | set | clear')
                    .setRequired(true)
                    .addChoices(
                        { name: 'status — حالة البروكسي', value: 'status' },
                        { name: 'set — تعيين بروكسي', value: 'set' },
                        { name: 'clear — مسح البروكسي', value: 'clear' },
                    )
            )
            .addStringOption(opt =>
                opt.setName('url')
                    .setDescription('http://user:pass@host:port or socks5://...')
                    .setRequired(false)
            ),
    ],
    handleScript,
    handleProxy,
    handleTokenInteraction,
};
