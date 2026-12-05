const {
	ApplicationIntegrationType,
	ChannelType,
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits: Permissions,
	SlashCommandBuilder,
} = require('discord.js');

const types = [
	ChannelType.GuildText,
	ChannelType.GuildAnnouncement,
	ChannelType.GuildVoice,
	ChannelType.GuildStageVoice,
	ChannelType.GuildForum,
	ChannelType.GuildMedia,
];

function channelOption(option) {
	return option
		.setName('channel')
		.setDescription('目标频道（默认当前频道）')
		.addChannelTypes(...types);
}

function permissionWarnings(channel, me, thread) {
	const permissions = channel.permissionsFor(me);
	const needsThread =
		thread || [ChannelType.GuildForum, ChannelType.GuildMedia].includes(channel.type);
	const required = [
		[Permissions.ViewChannel, '查看频道'],
		[Permissions.ReadMessageHistory, '读取消息历史'],
		[Permissions.AttachFiles, '附加文件'],
		needsThread
			? [Permissions.SendMessagesInThreads, '在讨论串中发送消息']
			: [Permissions.SendMessages, '发送消息'],
	];
	if (!needsThread && [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice].includes(channel.type)) {
		required.push([Permissions.SendMessagesInThreads, '在讨论串中发送消息']);
	}
	const missing = required.filter(([bit]) => !permissions?.has(bit)).map(([, name]) => name);
	let warning = missing.length ? '\n机器人缺少权限：' + missing.join('、') + '。' : '';
	if (!permissions?.has(Permissions.ManageMessages)) warning += '\n成功后不会删除原链接消息。';
	return warning;
}

module.exports = {
	global: true,
	data: new SlashCommandBuilder()
		.setName('auto-parse')
		.setDescription('管理频道的自动解析订阅')
		.setDefaultMemberPermissions(Permissions.ManageChannels)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.setContexts(InteractionContextType.Guild)
		.addSubcommand((sub) =>
			sub.setName('on').setDescription('开启自动解析').addChannelOption(channelOption),
		)
		.addSubcommand((sub) =>
			sub.setName('off').setDescription('关闭自动解析').addChannelOption(channelOption),
		)
		.addSubcommand((sub) => sub.setName('list').setDescription('列出本服务器订阅的频道')),
	async execute(interaction) {
		const store = interaction.client.autoParseChannels;
		const action = interaction.options.getSubcommand();
		const note =
			process.env.MEDIA_AUTO_DOWNLOAD === 'true'
				? ''
				: '\n这个 bot 目前没有开启自动解析，订阅会在开启后生效。';
		const payload = (content) => ({ content: content + note, flags: MessageFlags.Ephemeral });
		if (action === 'list') {
			let page = '';
			for (const { channelId, by, at } of store.list(interaction.guildId)) {
				if (!interaction.guild.channels.cache.has(channelId)) {
					store.forgetChannel(channelId);
					continue;
				}
				const line = `<#${channelId}> · <@${by}> · <t:${Math.floor(Date.parse(at) / 1000)}:f>\n`;
				if (page.length + line.length + note.length > 2000) {
					if (interaction.replied) await interaction.followUp(payload(page));
					else await interaction.reply(payload(page));
					page = '';
				}
				page += line;
			}
			const result = payload(page.trimEnd() || '目前没有订阅。');
			return interaction.replied ? interaction.followUp(result) : interaction.reply(result);
		}
		const selected = interaction.options.getChannel('channel') || interaction.channel;
		const thread = selected?.isThread();
		const channel = thread ? selected.parent : selected;
		if (!channel || !types.includes(channel.type)) {
			return interaction.reply(payload('请选择支持的服务器频道。'));
		}
		if (!channel.permissionsFor(interaction.member)?.has(Permissions.ManageChannels)) {
			return interaction.reply(payload('你没有管理目标频道的权限。'));
		}
		const target = `<#${channel.id}>（包括它底下的讨论串）`;
		const status = action === 'off'
			? store.unsubscribe(channel.id)
			: store.subscribe(interaction.guildId, channel.id, interaction.user.id);
		if (status === null) {
			return interaction.reply(payload('无法读取订阅文件，未更改订阅。请联系管理员检查文件并重启机器人。'));
		}
		if (action === 'off') {
			return interaction.reply(
				payload(
					status
						? `已对 ${target} 关闭自动解析。`
						: `${target} 本来就没开。`,
				),
			);
		}
		if (status === 'limit') {
			return interaction.reply(payload(`每个服务器最多订阅 ${store.maxPerGuild} 个频道。`));
		}
		const message =
			status === 'added' ? `已对 ${target} 开启自动解析。` : `${target} 已经是开启的。`;
		return interaction.reply(
			payload(message + permissionWarnings(channel, interaction.guild.members.me, thread)),
		);
	},
};
