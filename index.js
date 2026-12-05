// Node's fetch tries each of a host's addresses for only 250 ms; from the home network some hosts
// behind Cloudflare take longer to connect (OpenDota about 280 ms), which failed every attempt.
require('node:net').setDefaultAutoSelectFamilyAttemptTimeout(2000);

// Require the necessary discord.js classes
const fs = require('node:fs');
const path = require('node:path');
const cron = require('node-cron');
const { Client, Collection, Events, GatewayIntentBits, MessageFlags, Partials } = require('discord.js');
const { getPortfolioSnapshot } = require('./services/portfolio');
const { extractMediaUrls, isOnlyMediaUrls } = require('./services/media');
const { createChannelStore, shouldAutoParse } = require('./services/autoParseChannels');
const { setupVoiceHubs } = require('./services/voiceHubs');
const { setupVoiceLog } = require('./services/voiceLog');
const { moviesEnabled, runDaily: runDailyMovies, handleFeedbackButton } = require('./services/movies/recommender');
const { handlePickInteraction } = require('./services/movies/picks');
const { getFeature: getReportFeature, BUTTON_ID: REPORT_BUTTON_ID, MODAL_PREFIX: REPORT_MODAL_PREFIX } = require('./services/botReport');
const { handleAnimePickInteraction } = require('./services/anime/picks');
const { startDotaNotifications } = require('./services/dota/notify');
const {
	INITIAL_STATUS,
	isMediaQueueFull,
	getGuildUploadLimitBytes,
	postMedia,
	parseLogContext,
	reportBusy,
} = require('./services/mediaPost');
const {
	adminApiEnabled,
	syncGroups,
	reportJoin,
	reportLeave,
	reportActivity,
	reportPortfolio,
	reportDependencies,
	installConsoleCapture,
} = require('./services/adminApi');
const { collectDependencies } = require('./services/dependencies');
const {
	loadConfig: loadMagnetConfig,
	createState: createMagnetState,
	handleMagnetMessage,
	handleMagnetButton,
} = require('./services/magnetRelay');

installConsoleCapture('discord');

// Re-sync periodically so member counts stay fresh and changes missed while the admin was down catch up.
const ADMIN_SYNC_INTERVAL_MS = 60 * 60 * 1000;
// Total assets shown on the admin home page; every report is kept as history.
const ADMIN_PORTFOLIO_INTERVAL_MS = 15 * 60 * 1000;
// The admin checks dependencies upstream each time the list arrives, so this is the daily check.
const ADMIN_DEPENDENCY_INTERVAL_MS = 24 * 60 * 60 * 1000;

// Auto-parses links posted in subscribed server channels. Requires the privileged Message Content intent.
// The /x and「解析链接」commands work without it.
const mediaAutoDownloadEnabled = process.env.MEDIA_AUTO_DOWNLOAD === 'true';
// Magnet links DMed by a few allowed users are confirmed with buttons, then handed to OpenBot (see
// services/magnetRelay.js); it reads message text, so it needs the same Message Content intent.
const magnetConfig = loadMagnetConfig();
const magnetState = createMagnetState();
// GuildVoiceStates: who is in which voice channel, for the dynamic voice channels (/voice-hub).
const clientIntents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
const clientPartials = [];
if (mediaAutoDownloadEnabled || magnetConfig.enabled) {
	clientIntents.push(
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.DirectMessages,
		GatewayIntentBits.MessageContent,
	);
	// DM channels are not cached, so they arrive as partials.
	clientPartials.push(Partials.Channel);
}

// Create a new client instance
const client = new Client({ intents: clientIntents, partials: clientPartials });
client.autoParseChannels = createChannelStore();
setupVoiceHubs(client);
setupVoiceLog(client);

function toAdminGroup(guild) {
	return {
		external_id: guild.id,
		name: guild.name,
		icon_url: guild.iconURL({ size: 128 }),
		member_count: guild.memberCount,
	};
}

async function reportPortfolioToAdmin() {
	try {
		await reportPortfolio(await getPortfolioSnapshot('all'));
	}
	catch (error) {
		console.warn('Portfolio report to the admin failed:', error.message);
	}
}

async function reportDependenciesToAdmin() {
	try {
		await reportDependencies('yohaneowo-bot', await collectDependencies());
	}
	catch (error) {
		console.warn('Dependency report to the admin failed:', error.message);
	}
}

async function syncGuildsToAdmin() {
	const guilds = client.guilds.cache.filter((guild) => guild.available);
	const synced = await syncGroups('discord', guilds.map(toAdminGroup));
	if (synced) console.log(`Synced ${synced.length} servers to the admin.`);
}

// When the client is ready, run this code (only once).
// The distinction between `client: Client<boolean>` and `readyClient: Client<true>` is important for TypeScript developers.
// It makes some properties non-nullable.
client.once(Events.ClientReady, async (readyClient) => {
	console.log(`Ready! Logged in as ${readyClient.user.tag}`);
	if (mediaAutoDownloadEnabled) {
		console.log('Media link auto-download is enabled.');
		console.log(`Media link auto-parse: ${client.autoParseChannels.size} subscribed channel(s).`);
	}
	if (adminApiEnabled) {
		await syncGuildsToAdmin();
		setInterval(syncGuildsToAdmin, ADMIN_SYNC_INTERVAL_MS).unref();
		reportPortfolioToAdmin();
		setInterval(reportPortfolioToAdmin, ADMIN_PORTFOLIO_INTERVAL_MS).unref();
		reportDependenciesToAdmin();
		setInterval(reportDependenciesToAdmin, ADMIN_DEPENDENCY_INTERVAL_MS).unref();
		startDotaNotifications(readyClient);
	}

	if (moviesEnabled) {
		cron.schedule(process.env.MOVIE_CRON || '0 10 * * *', () => runDailyMovies(readyClient), {
			timezone: process.env.MOVIE_TIMEZONE || 'Asia/Taipei',
		});
		console.log('Daily movie recommendations are enabled.');
	}

	if (getReportFeature().config.enabled) {
		console.log('Bot problem reports are enabled.');
		getReportFeature()
			.redeliverPending()
			.then((sent) => sent && console.log(`Sent ${sent} bot problem report(s) that had not been delivered.`))
			.catch((error) => console.warn('[report] Re-sending pending reports failed:', error.message));
	}
});

if (adminApiEnabled) {
	client.on(Events.GuildCreate, (guild) => reportJoin('discord', toAdminGroup(guild)));
	client.on(Events.GuildUpdate, (oldGuild, newGuild) => reportJoin('discord', toAdminGroup(newGuild)));
	client.on(Events.GuildDelete, (guild) => {
		// An outage also fires GuildDelete; only a real removal should mark the server as left.
		if (guild.available) reportLeave('discord', guild.id);
	});
}

client.on(Events.ChannelDelete, (channel) => client.autoParseChannels.forgetChannel(channel.id));
client.on(Events.GuildDelete, (guild) => {
	if (guild.available) client.autoParseChannels.forgetGuild(guild.id);
});

if (mediaAutoDownloadEnabled) {
	client.on(Events.MessageCreate, async (message) => {
		if (message.author.bot) return;
		if (message.guildId) reportActivity('discord', message.guildId);
		if (!shouldAutoParse(message, client.autoParseChannels)) return;

		const allUrls = extractMediaUrls(message.content);
		const urls = allUrls.slice(0, 3);
		if (!urls.length) return;
		const logContext = parseLogContext('auto', message.guildId, message.author, message.member);
		// Stay silent when busy rather than answering every link with a "try later".
		if (isMediaQueueFull()) {
			for (const url of urls) reportBusy(url, logContext);
			return;
		}

		let allPosted = true;
		for (const url of urls) {
			const posted = await message
				.reply({ content: INITIAL_STATUS, allowedMentions: { repliedUser: false } })
				.then((status) =>
					postMedia({
						url,
						maxBytes: getGuildUploadLimitBytes(message.guild),
						sharerId: message.guild ? message.author.id : null,
						logContext,
						update: (payload) => status.edit(payload),
					}),
				)
				.catch((error) => {
					console.warn(`Media status reply failed for ${url}:`, error.message);
					return false;
				});
			allPosted &&= posted;
		}

		// Only delete when every link was posted and the message had nothing else in it.
		// Needs Manage Messages in servers; bots can never delete a user's DM messages.
		const handledAll = allPosted && urls.length === allUrls.length;
		if (handledAll && message.deletable && isOnlyMediaUrls(message.content)) {
			await message
				.delete()
				.catch((error) => console.warn('Failed to delete media link message:', error.message));
		}
	});
}

if (magnetConfig.enabled) {
	client.on(Events.MessageCreate, (message) =>
		handleMagnetMessage(message, magnetConfig, magnetState).catch((error) =>
			console.warn('Magnet handler failed:', error.message),
		),
	);
	console.log('Magnet hand-off is enabled.');
}

client.commands = new Collection();
const foldersPath = path.join(__dirname, 'commands');
const commandFolders = fs.readdirSync(foldersPath);
for (const folder of commandFolders) {
	const commandsPath = path.join(foldersPath, folder);
	const commandFiles = fs.readdirSync(commandsPath).filter((file) => file.endsWith('.js'));
	for (const file of commandFiles) {
		const filePath = path.join(commandsPath, file);
		const command = require(filePath);
		// Set a new item in the Collection with the key as the command name and the value as the exported module
		if ('data' in command && 'execute' in command) {
			client.commands.set(command.data.name, command);
		}
		else {
			console.log(
				`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`,
			);
		}
	}
}

client.on(Events.InteractionCreate, async (interaction) => {
	if (interaction.isAutocomplete()) {
		await interaction.client.commands
			.get(interaction.commandName)
			?.autocomplete?.(interaction)
			.catch((error) => console.warn(`Autocomplete for /${interaction.commandName} failed:`, error.message));
		return;
	}
	if (interaction.isButton() && interaction.customId === REPORT_BUTTON_ID) {
		await getReportFeature().handleButton(interaction).catch((error) => console.warn('[report] Report button failed:', error.message));
		return;
	}
	if (interaction.isModalSubmit() && interaction.customId.startsWith(REPORT_MODAL_PREFIX)) {
		await getReportFeature().handleModalSubmit(interaction).catch((error) => console.warn('[report] Report form failed:', error.message));
		return;
	}
	if (interaction.isButton() && interaction.customId.startsWith('magnet:')) {
		await handleMagnetButton(interaction, magnetConfig, magnetState).catch((error) =>
			console.warn('Magnet button failed:', error.message),
		);
		return;
	}
	if (interaction.isButton() && interaction.customId.startsWith('movie:')) {
		await handleFeedbackButton(interaction).catch((error) => console.warn('[movie] Feedback button failed:', error.message));
		return;
	}
	if ((interaction.isButton() || interaction.isStringSelectMenu()) && interaction.customId.startsWith('pick:')) {
		await handlePickInteraction(interaction).catch((error) => console.warn('[movie] Pick interaction failed:', error.message));
		return;
	}
	if ((interaction.isButton() || interaction.isStringSelectMenu()) && interaction.customId.startsWith('apick:')) {
		await handleAnimePickInteraction(interaction).catch((error) => console.warn('[anime] Pick interaction failed:', error.message));
		return;
	}
	if (!interaction.isChatInputCommand() && !interaction.isMessageContextMenuCommand()) return;
	if (interaction.guildId) reportActivity('discord', interaction.guildId);
	const command = interaction.client.commands.get(interaction.commandName);

	if (!command) {
		console.error(`No command matching ${interaction.commandName} was found.`);
		return;
	}

	try {
		await command.execute(interaction);
	}
	catch (error) {
		console.error(error);
		if (interaction.replied || interaction.deferred) {
			await interaction.followUp({
				content: 'There was an error while executing this command!',
				flags: MessageFlags.Ephemeral,
			});
		}
		else {
			await interaction.reply({
				content: 'There was an error while executing this command!',
				flags: MessageFlags.Ephemeral,
			});
		}
	}
});
// Log in to Discord with your client's token
client.login(process.env.TOKEN);
