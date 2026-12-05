const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

function createChannelStore({
	dir = DATA_DIR,
	fsImpl = fs,
	log = console,
	now = Date.now,
	maxPerGuild = 50,
} = {}) {
	const file = path.join(dir, 'auto-parse-channels.json');
	const channels = new Map();
	let loadFailed = false;
	try {
		const data = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
		if (
			data?.version !== 1 ||
			!data.channels ||
			typeof data.channels !== 'object' ||
			Array.isArray(data.channels)
		) {
			throw new TypeError('Invalid subscription file');
		}
		const entries = Object.entries(data.channels);
		for (const [id, entry] of entries) {
			if (
				!id ||
				typeof entry?.guildId !== 'string' ||
				!entry.guildId ||
				typeof entry.by !== 'string' ||
				!entry.by ||
				typeof entry.at !== 'string' ||
				!Number.isFinite(Date.parse(entry.at))
			) {
				throw new TypeError('Invalid subscription');
			}
		}
		for (const [id, entry] of entries) channels.set(id, entry);
	}
	catch (error) {
		if (error.code !== 'ENOENT') {
			log.warn('Cannot load auto-parse subscriptions:', error.message);
			if (error instanceof SyntaxError || error instanceof TypeError) {
				try {
					fsImpl.renameSync(file, file + '.corrupt-' + now());
				}
				catch (renameError) {
					log.warn('Cannot archive corrupt subscriptions:', renameError.message);
				}
			}
			else {
				loadFailed = true;
			}
		}
	}

	function save() {
		try {
			fsImpl.mkdirSync(dir, { recursive: true });
			fsImpl.writeFileSync(
				file + '.tmp',
				JSON.stringify({ version: 1, channels: Object.fromEntries(channels) }),
			);
			fsImpl.renameSync(file + '.tmp', file);
		}
		catch (error) {
			log.warn('Cannot save auto-parse subscriptions:', error.message);
		}
	}

	function list(guildId) {
		return Array.from(channels)
			.filter(([, entry]) => entry.guildId === guildId)
			.map(([channelId, { by, at }]) => ({ channelId, by, at }))
			.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	}

	function unsubscribe(id) {
		if (loadFailed) return null;
		if (!channels.delete(id)) return false;
		save();
		return true;
	}

	return {
		get size() {
			return channels.size;
		},
		maxPerGuild,
		list,
		isSubscribed: (id) => channels.has(id),
		subscribe(guildId, channelId, by) {
			if (loadFailed) return null;
			if (channels.has(channelId)) return 'exists';
			if (list(guildId).length >= maxPerGuild) return 'limit';
			channels.set(channelId, { guildId, by, at: new Date(now()).toISOString() });
			save();
			return 'added';
		},
		unsubscribe,
		forgetChannel: unsubscribe,
		forgetGuild(guildId) {
			const entries = list(guildId);
			for (const { channelId } of entries) channels.delete(channelId);
			if (entries.length) save();
		},
	};
}

function autoParseTarget(message) {
	if (!message.guildId) return null;
	return message.channel?.isThread() ? message.channel.parentId : message.channelId;
}

function shouldAutoParse(message, store, { dmEnabled = false } = {}) {
	return message.guildId ? store.isSubscribed(autoParseTarget(message)) : dmEnabled;
}

module.exports = { createChannelStore, autoParseTarget, shouldAutoParse };
