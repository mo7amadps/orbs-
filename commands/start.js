/*
╔══════════════════════════════════════════════════════════════════════╗
║                              row                              ║
║                     © row — All Rights Reserved              ║
╚══════════════════════════════════════════════════════════════════════╝
*/
const {
    SlashCommandBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
} = require('discord.js');
const { config } = require('../utils/config');
const { t, getLanguageOptions, LANGUAGES } = require('../utils/i18n');
const { isGuildMember, isStarter, isVip } = require('../utils/permissions');
const { isOwner } = require('../utils/guards');
const { setLanguage, hasStarted, getLanguage } = require('../database/db');

async function handleStart(client, interaction) {
    const userId = interaction.user.id;
    const invite = config.INVITE_LINK || 'https://discord.gg/row';

    // Must be inside a server the bot is in
    const member = await isGuildMember(client, userId, interaction);
    if (!member && !(interaction.guildId && client.guilds.cache.has(interaction.guildId))) {
        return interaction.reply({
            content: [
                '❌ **You must join our server first.**',
                '',
                'Please join this server, then run `/start` again:',
                invite,
            ].join('\n'),
            ephemeral: true,
        });
    }

    // In server: Starter/VIP required. In DM: any server member is enough.
    if (!isOwner(userId) && interaction.guildId) {
        const starter = await isStarter(client, userId, interaction);
        const vip = await isVip(client, userId, interaction);
        if (!starter && !vip) {
            return interaction.reply({
                content: [
                    '❌ **Starter role required in the server.**',
                    '',
                    'بالسيرفر لازم رول Starter — بالخاص يكفي تكون عضو بالسيرفر.',
                ].join('\n'),
                ephemeral: true,
            });
        }
    }

    // لو مسجّل قبل — ما يلزمه start مرة ثانية (يقدر يغيّر اللغة فقط)
    if (hasStarted(userId)) {
        const lang = getLanguage(userId);
        const langInfo = LANGUAGES[lang] || { name: lang, flag: '' };
        return interaction.reply({
            content: [
                `✅ **أنت مسجّل مسبقاً** — ما تحتاج \`/start\` مرة ثانية.`,
                `اللغة الحالية: ${langInfo.flag} **${langInfo.name}**`,
                '',
                'إذا تبي تغيّر اللغة، اختار من القائمة تحت.',
                'الأوامر: `/quest` · `/vip-quest` · `/my-quests` · `/stats`',
            ].join('\n'),
            components: [
                new ActionRowBuilder().addComponents(
                    new StringSelectMenuBuilder()
                        .setCustomId('start_lang_select')
                        .setPlaceholder('🌐 Change language / تغيير اللغة')
                        .addOptions(
                            getLanguageOptions().map(o =>
                                new StringSelectMenuOptionBuilder().setLabel(o.label).setValue(o.value)
                            )
                        )
                ),
            ],
            ephemeral: true,
        });
    }

    const options = getLanguageOptions().map(o =>
        new StringSelectMenuOptionBuilder().setLabel(o.label).setValue(o.value)
    );

    const select = new StringSelectMenuBuilder()
        .setCustomId('start_lang_select')
        .setPlaceholder('🌐 Language / اللغة')
        .addOptions(options);

    const row = new ActionRowBuilder().addComponents(select);

    await interaction.reply({
        content: t('en', 'start_welcome'),
        components: [row],
        ephemeral: true,
    });
}

async function handleLanguageSelect(interaction) {
    if (!interaction.isStringSelectMenu() || interaction.customId !== 'start_lang_select') return false;

    const lang = interaction.values[0];
    setLanguage(interaction.user.id, lang);

    const langInfo = LANGUAGES[lang] || { name: lang, flag: '' };
    const invite = config.INVITE_LINK || 'https://discord.gg/row';
    const mainChannelId = config.MAIN_CHANNEL_ID || process.env.MAIN_CHANNEL_ID || null;

    const lines = [
        t(lang, 'language_set') + `\n\n${langInfo.flag} **${langInfo.name}**`,
        '',
        t(lang, 'go_main_branch'),
    ];

    if (mainChannelId) {
        lines.push(`➡️ <#${mainChannelId}>`);
    }
    lines.push(invite);

    await interaction.update({
        content: lines.join('\n'),
        components: [],
    });
    return true;
}

module.exports = {
    data: [
        new SlashCommandBuilder()
            .setName('start')
            .setDescription('Start the bot & choose language / البداية واختيار اللغة')
            .setDMPermission(true),
    ],
    handleStart,
    handleLanguageSelect,
};
