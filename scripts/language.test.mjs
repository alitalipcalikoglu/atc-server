// What the installer and the `atc` commands say exists in Turkish and in English: every message is
// written in both side by side, and nothing Turkish is said outside such a pair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
/** Letters English has not, and the commonest words that hold none of them. */
const TURKISH = /[çğıöşüÇĞİÖŞÜ]|\b(yok|ve|ile|bir|hata|yedek\w*|geri|panelde|gerekli|kapal\w+)\b/;
const COMMANDS = ['doctor', 'logs', 'backup', 'restore', 'recover', 'pair', 'setup', 'update'];
const SHELL = [
	'install.sh',
	'install/atc',
	...readdirSync(join(root, 'install'))
		.filter((f) => f.endsWith('.sh'))
		.map((f) => `install/${f}`)
];
const SCRIPTS = [
	...COMMANDS.map((c) => `scripts/${c}.mjs`),
	...readdirSync(join(root, 'scripts/lib')).map((f) => `scripts/lib/${f}`),
	'agent/src/os/check.ts'
];

/** The end of the parenthesis that opens at `from`; quotes and templates are passed over. */
function closing(text, from) {
	const open = [];
	for (let i = from; i < text.length; i++) {
		const c = text[i];
		const inside = open.at(-1);
		if (c === '\\') i++;
		else if (inside === "'" || inside === '"') {
			if (c === inside) open.pop();
		} else if (inside === '`') {
			if (c === '`') open.pop();
			else if (c === '$' && text[i + 1] === '{') {
				open.push('{');
				i++;
			}
		} else if (c === "'" || c === '"' || c === '`') open.push(c);
		else if (c === '(' || c === '{' || c === '[') open.push(c);
		else if (c === ')' || c === '}' || c === ']') {
			open.pop();
			if (!open.length) return i;
		}
	}
	return text.length;
}

test('no command script says anything Turkish that has no English beside it', () => {
	const alone = [];
	for (const f of SCRIPTS) {
		let text = read(f)
			.replace(/\/\*[^]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
		for (let at; (at = text.search(/\bsay\(/)) >= 0;) {
			const end = closing(text, at + 3);
			const pair = text.slice(at, end);
			// (the English comes last: a call that ends in Turkish has none)
			if (TURKISH.test(pair.split('\n').at(-1).split(/['"`]/).at(-2) ?? ''))
				alone.push(`${f}: ${pair}`);
			text = text.slice(0, at) + text.slice(end + 1);
		}
		for (const line of text.split('\n')) if (TURKISH.test(line)) alone.push(`${f}: ${line.trim()}`);
	}
	assert.deepEqual(alone, []);
});

test('no message of the shell scripts is Turkish alone', () => {
	const alone = [];
	for (const f of SHELL) {
		const text = read(f).replace(/<<'USAGE'\n[^]*?\nUSAGE\n/g, '');
		for (const line of text.split('\n')) {
			if (/^\s*#/.test(line) || !TURKISH.test(line)) continue;
			// "Turkish" "English"
			const rest = line.replace(
				/"(?:[^"\\]|\\.|\$\([^)]*\))*" "(?:[^"\\]|\\.|\$\([^)]*\))*"/g,
				(pair) => (TURKISH.test(pair.slice(pair.lastIndexOf('" "'))) ? pair : '')
			);
			if (TURKISH.test(rest)) alone.push(`${f}: ${line.trim()}`);
		}
	}
	assert.deepEqual(alone, []);
});

test('the help names the same options in both languages', () => {
	for (const f of ['install.sh', 'install/atc']) {
		const usages = [...read(f).matchAll(/<<'USAGE'\n([^]*?)\nUSAGE\n/g)].map(([, text]) =>
			[...text.matchAll(/^ {2}(--[\w-]+|[a-z]+) /gm)].map((x) => x[1]).filter((w) => w !== 'sudo')
		);
		assert.equal(usages.length, 2, f);
		assert.deepEqual([...usages[0]].sort(), [...usages[1]].sort(), f);
	}
});

test('the installer speaks the language asked for, before anything else is read', () => {
	const run = (...args) =>
		spawnSync('bash', [join(root, 'install.sh'), ...args], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, ATC_CONF_DIR: '/nonexistent' }
		});
	assert.match(run('--help').stdout, /^ATC Server kurulumu/);
	assert.match(run('--lang', 'en', '--help').stdout, /^ATC Server installer/);
	assert.match(run('--nothing', '--lang=en').stderr, /ERROR:.* unknown option: --nothing/);
	assert.match(run('--lang', 'de').stderr, /--lang tr ya da en olmalı/);
	assert.match(run('--lang').stderr, /--lang tr ya da en olmalı/);
});

test('the commands speak the language the setup wrote', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-lang-'));
	try {
		const run = (file, env, ...args) =>
			spawnSync(process.execPath, [join(root, file), ...args], {
				encoding: 'utf8',
				env: { PATH: process.env.PATH, ATC_CONF_DIR: dir, ...env }
			}).stderr;
		assert.match(run('scripts/logs.mjs', {}, '--x'), /^bilinmeyen seçenek: --x/);
		writeFileSync(join(dir, 'panel.env'), 'ATC_LANG=en\n');
		assert.match(run('scripts/logs.mjs', {}, '--x'), /^unknown option: --x\n\nUsage: atc logs/);
		assert.match(run('scripts/logs.mjs', { ATC_LANG: 'tr' }, '--x'), /^bilinmeyen/);
		assert.match(run('scripts/setup.mjs', {}, '--lang', 'tr', '--x'), /^bilinmeyen seçenek/);
		assert.match(run('scripts/setup.mjs', {}, '--lang', 'de'), /--lang is either tr or en/);
		const help = execFileSync('bash', [join(root, 'install/atc'), 'help'], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, ATC_CONF_DIR: dir }
		});
		assert.match(help, /^Usage: atc/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
