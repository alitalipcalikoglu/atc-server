// regression: the setup writes panel.env anew on every run and nothing tried that path; the
// documented `--domain … --ssl` installation ran in no test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEnvFile } from './lib/env.mjs';
import { panelOrigin } from './lib/caddy-start.mjs';
import { agentEnvLines, firstAnswers, hostFromUrl, panelEnvLines } from './lib/setup-answers.mjs';

const args = (flags = {}) => ({
	flag: (name) => (typeof flags[name] === 'string' ? flags[name] : undefined),
	has: (name) => flags[name] === true
});

/** One run of the setup without questions: the file it leaves, from the flags and the file before. */
function run(flags, before = '') {
	const panel = parseEnvFile(before);
	const a = firstAnswers(args(flags), panel);
	const origin = panelOrigin({
		domain: a.domain,
		ssl: a.ssl,
		saved: panel.ORIGIN,
		primary: '192.0.2.10'
	});
	return (
		panelEnvLines(
			{
				...a,
				origin,
				appKey: panel.APP_KEY ?? 'key-made-once',
				dataDir: panel.DATA_DIR ?? '/var/lib/atc-server'
			},
			panel
		).join('\n') + '\n'
	);
}

test('the answers of --domain and --ssl land in the file', () => {
	const env = parseEnvFile(run({ '--domain': 'https://Panel.Example.com/', '--ssl': true }));
	assert.equal(env.DOMAIN, 'panel.example.com');
	assert.equal(env.SESSION_SECURE, 'true');
	assert.equal(env.ORIGIN, 'https://panel.example.com');
	assert.equal(env.PORT, '3900');
});

test('a second run with --yes changes no line', () => {
	for (const flags of [
		{},
		{ '--domain': 'panel.example.com', '--ssl': true },
		{ '--domain': 'panel.example.com', '--no-ssl': true, '--port': '4100' },
		{ '--ssl': true, '--backup-cron': '30 2 * * *' }
	]) {
		const first = run(flags);
		assert.equal(run({}, first), first, JSON.stringify(flags));
	}
});

test('what the setup does not ask is kept as the file had it', () => {
	const first = run({})
		.replace('LOG_LEVEL=info', 'LOG_LEVEL=debug')
		.replace('DATA_DIR=/var/lib/atc-server', 'DATA_DIR=/data/atc')
		.replace('DATABASE_URL=/var/lib/atc-server/panel.db', 'DATABASE_URL=/data/atc/panel.db');
	const env = parseEnvFile(run({ '--port': '4000' }, first));
	assert.deepEqual(
		[env.PORT, env.LOG_LEVEL, env.DATA_DIR, env.DATABASE_URL, env.APP_KEY],
		['4000', 'debug', '/data/atc', '/data/atc/panel.db', 'key-made-once']
	);
});

test('a flag changes its own answer and nothing else', () => {
	const first = run({ '--domain': 'panel.example.com', '--ssl': true });
	const second = parseEnvFile(run({ '--backup-cron': '0 5 * * *' }, first));
	assert.deepEqual({ ...parseEnvFile(first), BACKUP_CRON: '0 5 * * *' }, second);
});

test('host names and the agent file', () => {
	assert.equal(hostFromUrl('example.com:8443'), 'example.com');
	assert.equal(hostFromUrl('  '), '');
	assert.equal(hostFromUrl('http://'), '');
	assert.deepEqual(agentEnvLines({ gid: 990 }, { LOG_LEVEL: 'debug' }).slice(1), [
		'AGENT_SOCKET=/run/atc-server/agent.sock',
		'AGENT_SOCKET_GID=990',
		'LOG_LEVEL=debug'
	]);
});

// regression: an update added a line for the language, though it promises to change none
test('the language is written only when it is not Turkish, and is kept', () => {
	const of = (lang, panel) =>
		panelEnvLines(
			{
				port: 3900,
				origin: '',
				domain: '',
				ssl: false,
				appKey: 'k',
				backupCron: '0 3 * * *',
				dataDir: '/d',
				lang
			},
			panel
		).filter((l) => l.startsWith('ATC_LANG'));
	assert.deepEqual(of(undefined, {}), []);
	assert.deepEqual(of('tr', { ATC_LANG: 'en' }), []);
	assert.deepEqual(of('en', {}), ['ATC_LANG=en']);
	assert.deepEqual(of(undefined, { ATC_LANG: 'en' }), ['ATC_LANG=en']);
});
