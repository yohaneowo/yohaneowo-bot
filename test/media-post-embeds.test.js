// Verifies that all Discord media-posting paths (/x, message context menu, and channel auto-parse)
// suppress Discord's automatic URL preview embeds without altering post text or attachments.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags, MessagePayload } = require('discord.js');

const realMedia = require('../services/media');
const mediaPath = require.resolve('../services/media');
const adminPath = require.resolve('../services/adminApi');

const fakeMedia = {
	...realMedia,
	impl: async () => {
		throw new Error('no fake installed');
	},
	downloadMedia: (...args) => fakeMedia.impl(...args),
};
require.cache[mediaPath] = { id: mediaPath, filename: mediaPath, loaded: true, exports: fakeMedia };
require.cache[adminPath] = {
	id: adminPath,
	filename: adminPath,
	loaded: true,
	exports: { reportParse: () => undefined, withLogSite: (site, fn) => fn() },
};

const {
	INITIAL_STATUS,
	formatCaption,
	postMedia,
	postMediaForInteraction,
	postMediaForMessage,
} = require('../services/mediaPost');
const xCommand = require('../commands/utility/x');
const parseLinkCommand = require('../commands/utility/parse-link');
const { CAPTION_LINK_FOR_TESTS } = require('../services/botReport');

const X_ISSUE_URL = 'https://x.com/samuelzxis/status/2129999904374206959/video/1?a=tm8HQfFPspokUq_vPmA&s=46';
const THREADS_URL = 'https://www.threads.com/@example/post/C1234567890';
const IG_URL = 'https://www.instagram.com/reel/Cx123456789/';
const fakeLog = { info: () => undefined, warn: () => undefined };

function makeMedia(overrides = {}) {
	return {
		files: [{ path: '/tmp/video.mp4', name: 'video.mp4' }],
		author: 'Test Author @tester',
		text: 'Check this https://t.co/ZkFcjFjEq7',
		compressed: false,
		site: 'X',
		log: fakeLog,
		cleanup: async () => undefined,
		...overrides,
	};
}

function makeInteraction({ optionUrl = '', targetContent = '', guildId = 'guild-1' } = {}) {
	const replies = [];
	const followUps = [];
	const edits = [];
	return {
		replies,
		followUps,
		edits,
		interaction: {
			guildId,
			attachmentSizeLimit: 10_000_000,
			user: { id: 'user-1', displayName: 'Tester' },
			member: { displayName: 'Tester' },
			options: { getString: () => optionUrl },
			targetMessage: { content: targetContent },
			reply: async (payload) => {
				replies.push(payload);
				return { id: 'reply-1', channelId: 'chan-1' };
			},
			followUp: async (payload) => {
				followUps.push(payload);
				return { id: `followup-${followUps.length}`, channelId: 'chan-1' };
			},
			editReply: async (payload) => {
				edits.push(payload);
				return { id: typeof payload.message === 'string' ? 'reply-1' : payload.message.id, channelId: 'chan-1' };
			},
		},
	};
}

beforeEach(() => {
	fakeMedia.impl = async () => makeMedia();
});

test('formatCaption wraps only the top source link and preserves post text boundaries verbatim', () => {
	const text = [
		'Short link https://t.co/ZkFcjFjEq7 and external https://example.com/news，无空格中文',
		'Already wrapped <https://example.com/wrapped>',
		'Markdown [label](https://example.com/md) and [wrapped](<https://example.com/md2>)',
		'Inline code `https://t.co/in-code`',
		'```',
		'https://example.com/in-block',
		'```',
	].join('\n');

	const caption = formatCaption({ author: 'Author @a', text, compressed: false }, X_ISSUE_URL, '123456789012345678');
	const lines = caption.split('\n');

	assert.equal(lines[0], `-# <@123456789012345678> 分享 · <${X_ISSUE_URL}>`);
	assert.equal(CAPTION_LINK_FOR_TESTS.exec(lines[0])?.[1], X_ISSUE_URL);
	assert.equal(lines[1], '**Author @a**');
	assert.ok(caption.includes('https://t.co/ZkFcjFjEq7'));
	assert.ok(caption.includes('https://example.com/news，无空格中文'));
	assert.ok(caption.includes('<https://example.com/wrapped>'));
	assert.equal(caption.includes('<<https://'), false, 'must not double-wrap existing angle brackets');
	assert.ok(caption.includes('[label](https://example.com/md)'));
	assert.ok(caption.includes('[wrapped](<https://example.com/md2>)'));
	assert.ok(caption.includes('`https://t.co/in-code`'));
	assert.ok(caption.includes('```\nhttps://example.com/in-block\n```'));
});

test('/x suppresses Discord auto-embeds on both initial reply and final media edit with t.co link', async () => {
	fakeMedia.impl = async () =>
		makeMedia({
			author: 'Samuel @samuelzxis',
			text: 'Look at this clip https://t.co/ZkFcjFjEq7',
			files: [{ path: '/tmp/video.mp4', name: 'video.mp4' }],
		});

	const { interaction, replies, edits } = makeInteraction({ optionUrl: X_ISSUE_URL });
	await xCommand.execute(interaction);

	assert.equal(replies.length, 1);
	assert.deepEqual(replies[0], {
		content: INITIAL_STATUS,
		flags: MessageFlags.SuppressEmbeds,
	});

	const finalEdit = edits.at(-1);
	assert.equal(finalEdit.message, '@original');
	assert.equal(finalEdit.flags, MessageFlags.SuppressEmbeds);
	assert.equal(finalEdit.embeds, undefined, 'media posts never send custom embeds');
	assert.deepEqual(finalEdit.allowedMentions, { parse: [] });
	assert.deepEqual(finalEdit.files, [{ attachment: '/tmp/video.mp4', name: 'video.mp4' }]);
	assert.equal(finalEdit.content.split('\n')[0], `-# <${X_ISSUE_URL}>`);
	assert.match(finalEdit.content, /https:\/\/t\.co\/ZkFcjFjEq7/);
});

test('context menu 「解析链接」 suppresses embeds across reply, followUp and every editReply for multiple sites', async () => {
	fakeMedia.impl = async (url) => {
		if (url === X_ISSUE_URL) {
			return makeMedia({ site: 'X', text: 'Tweet with https://t.co/ZkFcjFjEq7' });
		}
		return makeMedia({
			site: 'Threads',
			author: 'Threads User @example',
			text: 'External [article](https://example.com/post) and <https://example.com/keep>',
			files: [{ path: '/tmp/image-1.jpg', name: 'image-1.jpg' }],
		});
	};

	const { interaction, replies, followUps, edits } = makeInteraction({
		targetContent: `${X_ISSUE_URL} ${THREADS_URL}`,
	});
	await parseLinkCommand.execute(interaction);

	assert.equal(replies.length, 1);
	assert.equal(replies[0].flags, MessageFlags.SuppressEmbeds);
	assert.equal(followUps.length, 1);
	assert.deepEqual(followUps[0], {
		content: INITIAL_STATUS,
		flags: MessageFlags.SuppressEmbeds,
	});

	const mediaEdits = edits.filter((edit) => Array.isArray(edit.files));
	assert.equal(mediaEdits.length, 2);
	assert.equal(mediaEdits[0].message, '@original');
	assert.equal(mediaEdits[0].flags, MessageFlags.SuppressEmbeds);
	assert.deepEqual(mediaEdits[1].message, { id: 'followup-1', channelId: 'chan-1' });
	assert.equal(mediaEdits[1].flags, MessageFlags.SuppressEmbeds);
	assert.ok(mediaEdits[1].content.includes('[article](https://example.com/post)'));
	assert.ok(mediaEdits[1].content.includes('<https://example.com/keep>'));
	assert.equal(mediaEdits[1].content.includes('<<'), false);
});

test('channel auto-parse (postMediaForMessage) suppresses embeds on reply and edit in guilds and DMs', async () => {
	fakeMedia.impl = async () =>
		makeMedia({
			site: 'Instagram',
			author: 'Creator @ig',
			text: 'Full link https://example.com/shop and <https://example.com/bio>',
			files: [{ path: '/tmp/reel.mp4', name: 'video.mp4' }],
		});

	for (const guild of [{ id: 'guild-1', premiumTier: 0 }, null]) {
		const replyPayloads = [];
		const editPayloads = [];
		const message = {
			guild,
			guildId: guild?.id ?? null,
			author: { id: '999888777666555444', displayName: 'Sharer' },
			member: guild ? { displayName: 'Sharer' } : null,
			reply: async (payload) => {
				replyPayloads.push(payload);
				return {
					id: 'status-1',
					channelId: 'chan-1',
					edit: async (editPayload) => {
						editPayloads.push(editPayload);
						return { id: 'status-1', channelId: 'chan-1' };
					},
				};
			},
		};

		const posted = await postMediaForMessage(message, IG_URL, {
			source: 'auto',
			group_external_id: guild?.id ?? null,
			user_external_id: message.author.id,
			user_name: 'Sharer',
		});

		assert.equal(posted, true);
		assert.deepEqual(replyPayloads[0], {
			content: INITIAL_STATUS,
			allowedMentions: { repliedUser: false },
			flags: MessageFlags.SuppressEmbeds,
		});
		const finalEdit = editPayloads.at(-1);
		assert.equal(finalEdit.flags, MessageFlags.SuppressEmbeds);
		assert.deepEqual(finalEdit.allowedMentions, { parse: [] });
		assert.deepEqual(finalEdit.files, [{ attachment: '/tmp/reel.mp4', name: 'video.mp4' }]);
		const expectedFirstLine = guild ? `-# <@${message.author.id}> 分享 · <${IG_URL}>` : `-# <${IG_URL}>`;
		assert.equal(finalEdit.content.split('\n')[0], expectedFirstLine);
	}
});

test('postMediaForMessage returns false when the initial status reply fails', async () => {
	const message = {
		guild: null,
		author: { id: 'u1' },
		reply: async () => {
			throw new Error('Missing Permissions');
		},
	};
	const posted = await postMediaForMessage(message, X_ISSUE_URL, { source: 'auto' });
	assert.equal(posted, false);
});

test('postMediaForInteraction and postMedia suppress embeds on error and preserve ephemeral command errors', async () => {
	fakeMedia.impl = async () => {
		throw new Error('upstream failed');
	};
	const { interaction, replies, edits } = makeInteraction({ optionUrl: X_ISSUE_URL });
	await postMediaForInteraction(interaction, [X_ISSUE_URL]);
	assert.equal(replies[0].flags, MessageFlags.SuppressEmbeds);
	assert.equal(edits.at(-1).flags, MessageFlags.SuppressEmbeds);
	assert.equal(edits.at(-1).content.split('\n')[0], `-# <${X_ISSUE_URL}>`);

	const invalidX = makeInteraction({ optionUrl: 'https://example.com/not-supported' });
	await xCommand.execute(invalidX.interaction);
	assert.equal(invalidX.replies[0].flags, MessageFlags.Ephemeral);

	const invalidMenu = makeInteraction({ targetContent: 'just text without supported links' });
	await parseLinkCommand.execute(invalidMenu.interaction);
	assert.equal(invalidMenu.replies[0].flags, MessageFlags.Ephemeral);
});

test('discord.js MessagePayload serializes flags as numeric SUPPRESS_EMBEDS (4) across interaction, webhook and message targets', async () => {
	const updates = [];
	await postMedia({
		url: X_ISSUE_URL,
		maxBytes: 10_000_000,
		update: async (payload) => {
			updates.push(payload);
			return { id: 'msg-1', channelId: 'chan-1' };
		},
		logContext: { source: 'command', group_external_id: 'g', user_external_id: 'u', user_name: 'tester' },
	});

	const finalPayload = updates.at(-1);
	const fakeClient = { options: {} };
	for (const target of [
		{ client: fakeClient, isRepliable: () => true },
		{ client: fakeClient, name: 'interaction-webhook' },
		{ client: fakeClient, channel: { client: fakeClient } },
	]) {
		const { body } = MessagePayload.create(target, finalPayload).resolveBody();
		assert.equal(body.flags, MessageFlags.SuppressEmbeds);
		assert.equal(body.flags, 4);
		assert.deepEqual(body.allowed_mentions, { parse: [] });
		assert.equal(body.embeds, undefined);
		assert.equal(body.attachments.length, 1);
	}
});
