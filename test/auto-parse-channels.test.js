const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createChannelStore, shouldAutoParse } = require('../services/autoParseChannels');
const command = require('../commands/utility/auto-parse');

let dir, store;
const open = (options) => createChannelStore({ dir, ...options });
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-parse-'));
	store = open();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('T1 empty directory', () => {
	assert.equal(store.isSubscribed('c'), false);
	assert.deepEqual(store.list('a'), []);
});

test('T2 subscription is idempotent', () => {
	assert.equal(store.subscribe('a', 'c', 'u'), 'added');
	assert.equal(store.subscribe('a', 'c', 'v'), 'exists');
	assert.equal(store.isSubscribed('c'), true);
	assert.equal(store.list('a')[0].by, 'u');
});

test('T3 subscriptions survive restart', () => {
	store.subscribe('a', 'c', 'u');
	assert.deepEqual(open().list('a'), store.list('a'));
});

test('T4 unsubscribe is durable and idempotent', () => {
	store.subscribe('a', 'c', 'u');
	assert.equal(store.unsubscribe('c'), true);
	assert.equal(store.unsubscribe('c'), false);
	assert.equal(open().isSubscribed('c'), false);
});

test('T5 list filters by guild and sorts by subscription time', () => {
	let time = 20;
	store = open({ now: () => time-- });
	store.subscribe('a', 'c', 'u');
	store.subscribe('a', 'd', 'u');
	store.subscribe('b', 'e', 'u');
	assert.deepEqual(
		store.list('a').map((entry) => entry.channelId),
		['d', 'c'],
	);
});

test('T6 deletion cleanup persists', () => {
	store.subscribe('a', 'c', 'u');
	store.subscribe('b', 'd', 'u');
	store.subscribe('b', 'e', 'u');
	store.subscribe('a', 'f', 'u');
	store.forgetChannel('c');
	store.forgetGuild('b');
	const loaded = open();
	assert.equal(loaded.size, 1);
	assert.equal(loaded.isSubscribed('f'), true);
});

test('T7 corrupt JSON and invalid records are archived', () => {
	const file = path.join(dir, 'auto-parse-channels.json');
	for (const [time, content] of ['{not json', '{"version":1,"channels":{"bad":{}}}'].entries()) {
		fs.writeFileSync(file, content);
		const warnings = [];
		assert.equal(
			open({ now: () => time, log: { warn: (...args) => warnings.push(args) } }).size,
			0,
		);
		assert.equal(fs.readFileSync(file + '.corrupt-' + time, 'utf8'), content);
		assert.equal(warnings.length, 1);
	}
});

test('T8 failed save retains state and next change retries', () => {
	const warnings = [];
	const fsImpl = {
		...fs,
		writeFileSync() {
			throw new Error('disk full');
		},
	};
	store = open({ fsImpl, log: { warn: (...args) => warnings.push(args) } });
	store.subscribe('a', 'c', 'u');
	assert.equal(store.isSubscribed('c'), true);
	assert.equal(warnings.length, 1);
	fsImpl.writeFileSync = fs.writeFileSync;
	store.subscribe('a', 'd', 'u');
	assert.equal(open().size, 2);
});

test('T9 guild limit only rejects new entries for that guild', () => {
	store = open({ maxPerGuild: 1 });
	store.subscribe('a', 'c', 'u');
	assert.equal(store.subscribe('a', 'c', 'u'), 'exists');
	assert.equal(store.subscribe('a', 'd', 'u'), 'limit');
	assert.equal(store.subscribe('b', 'e', 'u'), 'added');
	assert.equal(open().isSubscribed('d'), false);
});

test('T10 guild messages need a subscription', () => {
	store.subscribe('a', 'c', 'u');
	assert.equal(shouldAutoParse({ guildId: 'a', channelId: 'c' }, store), true);
	assert.equal(shouldAutoParse({ guildId: 'a', channelId: 'd' }, store), false);
});

test('T11 threads follow their parent', () => {
	const message = {
		guildId: 'a',
		channelId: 't',
		channel: { isThread: () => true, parentId: 'c' },
	};
	assert.equal(shouldAutoParse(message, store), false);
	store.subscribe('a', 'c', 'u');
	assert.equal(shouldAutoParse(message, store), true);
});

test('T12 DMs are disabled by default', () => {
	const dm = { guildId: null, channelId: 'dm' };
	assert.equal(shouldAutoParse(dm, store), false);
	assert.equal(shouldAutoParse(dm, store, { dmEnabled: false }), false);
	assert.equal(shouldAutoParse(dm, store, { dmEnabled: true }), true);
});

test('T13 target channel permissions guard both on and off', async () => {
	const target = {
		id: 'c',
		type: ChannelType.GuildText,
		isThread: () => false,
		permissionsFor: () => ({ has: () => false }),
	};
	for (const action of ['on', 'off']) {
		if (action === 'off') store.subscribe('a', 'c', 'u');
		let reply;
		await command.execute({
			client: { autoParseChannels: store },
			options: { getSubcommand: () => action, getChannel: () => target },
			reply: (result) => {
				reply = result;
			},
		});
		assert.match(reply.content, /没有管理目标频道/);
		assert.equal(reply.flags, MessageFlags.Ephemeral);
		assert.equal(store.isSubscribed('c'), action === 'off');
	}
});

async function runCommand(action, type, missing = []) {
	const target = {
		id: 'target',
		type,
		isThread: () => false,
		permissionsFor: () => ({ has: (bit) => !missing.includes(bit) }),
	};
	return command.execute({
		guildId: 'a',
		guild: { members: { me: {} } },
		user: { id: 'u' },
		client: { autoParseChannels: store },
		options: { getSubcommand: () => action, getChannel: () => target },
		reply: (result) => result,
	});
}

test('on warns about missing thread permissions on text, announcement and voice channels', async () => {
	for (const type of [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice]) {
		const reply = await runCommand('on', type, [PermissionFlagsBits.SendMessagesInThreads]);
		assert.match(reply.content, /开启自动解析/);
		assert.match(reply.content, /机器人缺少权限：在讨论串中发送消息。/);
		assert.equal(open().isSubscribed('target'), true);
		store.unsubscribe('target');
	}
});

test('on and off preserve the existing file after a startup read error', async () => {
	store.subscribe('a', 'target', 'original');
	const file = path.join(dir, 'auto-parse-channels.json');
	const original = fs.readFileSync(file);
	for (const code of ['EACCES', 'EBUSY', 'EISDIR']) {
		const warnings = [];
		store = open({
			fsImpl: {
				...fs,
				readFileSync() {
					throw Object.assign(new Error(code), { code });
				},
			},
			log: { warn: (...args) => warnings.push(args) },
		});
		assert.equal(warnings.length, 1);
		for (const action of ['on', 'off']) {
			const reply = await runCommand(action, ChannelType.GuildText);
			assert.match(reply.content, /无法读取订阅文件，未更改订阅/);
			assert.equal(store.size, 0);
			assert.deepEqual(fs.readFileSync(file), original);
		}
	}
	assert.equal(open().unsubscribe('target'), true);
});
