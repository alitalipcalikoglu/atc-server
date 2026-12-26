import { gate, settledNow } from '#lib/server/platform/turns-testing.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIRROR_SCRIPT, syncMirror } from './git-access.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { LFS_CHECK, MODULES_SCRIPT } from './git-fetch.js';

const BASE = 'https://git.test:8443';
let root: string;
let server: string;
const identity = {
	GIT_AUTHOR_NAME: 'a',
	GIT_AUTHOR_EMAIL: 'a@b.c',
	GIT_COMMITTER_NAME: 'a',
	GIT_COMMITTER_EMAIL: 'a@b.c'
};
const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
	execFileSync(cmd, args, {
		cwd,
		env: { PATH: '/usr/bin:/bin', HOME: root, ...identity, ...env },
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe']
	}).trim();

/** A repository of the pretended server, with the given files. */
function repo(name: string, files: Record<string, string>): string {
	const dir = join(server, `${name}.git`);
	mkdirSync(dir, { recursive: true });
	run('git', ['init', '-q', '-b', 'main'], dir);
	return commit(dir, files);
}
function commit(dir: string, files: Record<string, string>): string {
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		writeFileSync(join(dir, f), text);
	}
	run('git', ['add', '-A'], dir);
	run('git', ['commit', '-qm', 'c'], dir);
	return dir;
}
/** Links `address` at `path`, pointing at the last commit of the repository `name`. */
function link(parent: string, path: string, address: string, name: string): void {
	const sha = run('git', ['rev-parse', 'HEAD'], join(server, `${name}.git`));
	run('git', ['update-index', '--add', '--cacheinfo', `160000,${sha},${path}`], parent);
	const file = join(parent, '.gitmodules');
	const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
	writeFileSync(file, `${old}[submodule "${path}"]\n\tpath = ${path}\n\turl = ${address}\n`);
	run('git', ['add', '.gitmodules'], parent);
	run('git', ['commit', '-qm', 'link'], parent);
}
/** The mirror step as the Git user runs it; the pretended server is reached through insteadOf. */
function mirror(subs: '0' | '1'): string {
	const dir = join(root, 'mirror');
	mkdirSync(dir, { recursive: true });
	run('bash', ['-c', MIRROR_SCRIPT, 'mirror', 'acme/shop', 'main', BASE, subs], dir, {
		HOME: '/nonexistent',
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: `url.${server}/.insteadOf`,
		GIT_CONFIG_VALUE_0: `${BASE}/`
	});
	return dir;
}
function release(dir: string): string {
	const env = { GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_TERMINAL_PROMPT: '0' };
	const to = join(root, `release-${Math.floor(performance.now() * 1000)}`);
	run(
		'git',
		['clone', '-q', '--depth', '1', '--branch', 'main', `${BASE}/acme/shop.git`, to],
		root,
		env
	);
	run('bash', ['-c', MODULES_SCRIPT, 'submodules', to], root, env);
	return to;
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'atc-mirror-'));
	server = join(root, 'server');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the mirror of an account repository', () => {
	it('takes submodules of the same server along, however they are written and nested', () => {
		repo('acme/deep', { 'deep.txt': 'deep' });
		const lib = repo('acme/lib', { 'lib.txt': 'lib' });
		link(lib, 'deep', '../deep.git', 'acme/deep');
		repo('group/team/ui', { 'ui.txt': 'ui' });
		const shop = repo('acme/shop', { 'index.js': '1' });
		link(shop, 'lib', 'git@git.test:acme/lib.git', 'acme/lib');
		link(shop, 'ui', `${BASE}/group/team/ui`, 'group/team/ui');
		const to = release(mirror('1'));
		expect(readFileSync(join(to, 'lib/lib.txt'), 'utf8')).toBe('lib');
		expect(readFileSync(join(to, 'lib/deep/deep.txt'), 'utf8')).toBe('deep');
		expect(readFileSync(join(to, 'ui/ui.txt'), 'utf8')).toBe('ui');
	});

	it('reads no other repository of the account unless that was asked for', () => {
		repo('acme/secret', { 'key.txt': 'secret' });
		const shop = repo('acme/shop', { 'index.js': '1' });
		link(shop, 'secret', `${BASE}/acme/secret.git`, 'acme/secret');
		const dir = mirror('0');
		expect(run('ls', [], dir).split('\n')).toEqual(['gitconfig', 'repo.git']);
		const to = release(dir);
		expect(readFileSync(join(to, 'index.js'), 'utf8')).toBe('1');
		expect(existsSync(join(to, 'secret/key.txt'))).toBe(false);
	});

	it('names a submodule with a strange address as nothing to fetch', () => {
		const shop = repo('acme/shop', { 'index.js': '1' });
		writeFileSync(
			join(shop, '.gitmodules'),
			['$(touch pwned)', '../../../../etc', '--upload-pack=x', 'ext::sh -c id', 'file:///etc']
				.map((url, i) => `[submodule "s${i}"]\n\tpath = s${i}\n\turl = "${url}"\n`)
				.join('')
		);
		run('git', ['add', '-A'], shop);
		run('git', ['commit', '-qm', 'odd'], shop);
		const dir = mirror('1');
		expect(run('ls', [], dir).split('\n')).toEqual(['gitconfig', 'repo.git']);
	});
});

describe('Git LFS', () => {
	it('is looked for in the attributes of the commit, in any folder', () => {
		const plain = repo('acme/plain', { 'a.txt': 'filter=lfs', '.gitattributes': '* text=auto' });
		const check = (dir: string) => run('bash', ['-c', LFS_CHECK, 'inspect', dir, 'HEAD'], root);
		expect(check(plain)).toBe('');
		expect(check(commit(plain, { 'assets/.gitattributes': '*.bin filter=lfs diff=lfs' }))).toBe(
			'lfs'
		);
	});
});

// review (whole-project analysis): fetching moved from the panel's account to one that cannot reach
// the root agent; a mirror made before still belongs to the panel's
describe('syncMirror', () => {
	it('hands an old mirror over once', async () => {
		const access = {
			repo: 'a/b',
			url: 'https://x.test/a/b.git',
			base: 'https://x.test',
			user: 'atc-git',
			env: {},
			submodules: false
		};
		const handed = async (owner: string | null) => {
			const calls: { op: string; params: { recursive?: boolean } }[] = [];
			const agent = {
				call: (op: string, params: { recursive?: boolean }) => {
					calls.push({ op, params });
					if (op === 'fs.stat')
						return owner ? Promise.resolve({ user: owner }) : Promise.reject(new Error('none'));
					return Promise.resolve({ ok: true });
				}
			} as never;
			await syncMirror(
				{ id: 'shop', user: 'app-shop' },
				access,
				'main',
				agent,
				() => () => Promise.resolve('')
			);
			return calls.filter((c) => c.op === 'fs.chown' && c.params.recursive).map((c) => c.params);
		};
		expect(await handed('atc-panel')).toEqual([
			{ path: '/srv/atc-git/shop', user: 'atc-git', group: 'app-shop', recursive: true }
		]);
		expect(await handed('atc-git')).toEqual([]);
		expect(await handed(null)).toEqual([]);
	});
});

// audit 2026-12-26: the agent refused the second fetch, and with it went the deploy a push had asked for
it('fetches into a mirror one after another, and says that it waits', async () => {
	const door = gate();
	const steps: string[] = [];
	const said: string[] = [];
	const agent = { call: () => Promise.resolve(null) } as unknown as AgentLike;
	const access = {
		user: 'git',
		repo: 'acme/shop',
		base: BASE,
		submodules: false,
		env: {}
	} as never;
	const sync = (n: number) =>
		syncMirror(
			{ id: 'shop', user: 'app-shop' },
			access,
			'main',
			agent,
			() => async () => {
				steps.push(`start ${n}`);
				if (n === 1) await door.shut;
				steps.push(`end ${n}`);
				return '';
			},
			(l) => said.push(l)
		);
	const [script, deploy] = [sync(1), sync(2)];
	await settledNow();
	expect(steps).toEqual(['start 1']);
	expect(said).toEqual([expect.stringContaining('waiting')]);
	door.open();
	await Promise.all([script, deploy]);
	expect(steps.indexOf('start 2')).toBeGreaterThan(steps.lastIndexOf('end 1'));
});
