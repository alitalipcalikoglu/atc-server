// regression: a stack's `ports: "8080:80"` was open on every address of the server, past the
// firewall, while the installation said published ports stay inside. The daemon's `ip` covers its
// own bridge only; every Compose project has a network of its own.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	config: {},
	/** Whether the Compose at hand knows `!override` in a second file. */
	overrides: true,
	/** The file of the stack does not parse. */
	broken: false,
	/** Whether the Compose at hand reads its own resolved file back to the same services. */
	readsBack: true,
	/** What `docker compose pull --help` names. */
	pullHelp: '--ignore-buildable --policy string',
	/** Nothing can be mounted here. */
	noView: false,
	/** Whether the Compose at hand can leave the `env_file` entries in the resolved file. */
	keepsEnvFiles: true,
	/** The mounts of the project's containers. */
	mounts: [] as { Type: string; Source: string }[],
	/** Names held as "there is none". */
	absent: [] as string[],
	/** Root's folder of the held files, of each started command. */
	folders: [] as string[],
	/** The text of the copy each started command was given. */
	copies: [] as (string | null)[],
	/** Compose's answer by the text of the file it is asked about. */
	configOf: undefined as ((text: string) => object) | undefined,
	/** Something that happens while a command runs. */
	onRun: undefined as (() => void) | undefined,
	/** How the commands end, in turn, and what they say; 0 after them. */
	ends: [] as { code: number; says: string }[],
	asked: [] as { args: string[]; input?: string }[],
	ran: [] as { args: string[]; input?: string }[]
}));
type Stack = { services: Record<string, { ports?: Record<string, unknown>[] }> };
/** What Compose makes of the stack's file and the one on its standard input. */
function together(config: Stack, second: string): Stack {
	const lists = new Map<string, Record<string, unknown>[]>();
	let service = '';
	for (const line of second.split('\n')) {
		const name = /^ {2}("[^"]+"):$/.exec(line);
		if (name) lists.set((service = JSON.parse(name[1]!) as string), []);
		const entry = /^ {6}- (.+)$/.exec(line);
		if (entry) lists.get(service)!.push(JSON.parse(entry[1]!.replaceAll('$$', '$')) as never);
	}
	return {
		services: Object.fromEntries(
			Object.entries(config.services).map(([name, svc]) => [
				name,
				lists.has(name)
					? {
							...svc,
							// one that knows `!override` replaces the list, an older one adds to it
							ports: host.overrides ? lists.get(name) : [...(svc.ports ?? []), ...lists.get(name)!]
						}
					: svc
			])
		)
	};
}
/** What the first file of a command holds: the one that is held for it, never the stack's own. */
function fileText(args: string[], held: string): string | null {
	const path = args.includes('-f') ? args[args.indexOf('-f') + 1]! : '-';
	return path === '-' ? null : readFileSync(join(held, 'layer', basename(path)), 'utf8');
}
/** The command that runs over the held files, and root's folder of them. */
function unwrap(args: string[]): { args: string[]; held: string } {
	const [held, , ...rest] = args.slice(6);
	return { args: rest.slice(rest.indexOf('--') + 2), held: held! };
}
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, all: string[], opts: { input?: string } = {}) => {
		if (cmd === 'mknod' || all.at(-1) === 'true') {
			if (cmd !== 'mknod' && host.noView) return Promise.reject(new Error('mount: denied'));
			if (cmd === 'mknod') host.absent.push(basename(all[1]!));
			return Promise.resolve({ code: 0, stderr: '', stdout: '' });
		}
		const { args, held } = cmd === 'unshare' ? unwrap(all) : { args: all, held: '' };
		host.asked.push({ args, input: opts.input });
		if (!host.keepsEnvFiles && args.includes('--no-env-resolution'))
			return Promise.reject(
				new AgentError('exec_failed', 'docker exited with 1', {
					stderr: 'unknown flag: --no-env-resolution'
				})
			);
		if (host.broken && args.includes('config'))
			return Promise.reject(new Error('yaml: line 4: did not find expected key'));
		if (args.includes('--help'))
			return Promise.resolve({ code: 0, stderr: '', stdout: host.pullHelp });
		// the hashes of the services: of the file, and of what was handed in on the standard input
		if (args.includes('--hash'))
			return Promise.resolve({
				code: 0,
				stderr: '',
				stdout: opts.input === undefined || host.readsBack ? 'web 1a\ndb 2b\n' : 'web 9z\n'
			});
		const own = args.includes('config')
			? (host.configOf?.(fileText(args, held) ?? '') ?? host.config)
			: {};
		const config = opts.input === undefined ? own : together(own as Stack, opts.input);
		return Promise.resolve({
			code: 0,
			stderr: '',
			stdout: args.includes('config') ? JSON.stringify(config) : ''
		});
	}
}));
vi.mock('./docker-engine.ts', async (actual) => ({
	...(await actual<object>()),
	api: () => Promise.resolve({ status: 200, body: JSON.stringify([{ Mounts: host.mounts }]) })
}));
vi.mock('./stream.ts', () => ({
	stream: (
		_cmd: string,
		args: string[],
		ctx: { emit: (event: string, data: unknown) => void },
		_ms: number,
		_env: unknown,
		input?: string,
		{ inside }: { inside?: (cmd: string, a: string[]) => { args: string[] } } = {}
	) => {
		host.ran.push({ args, input });
		const held = inside ? unwrap(inside('docker', args).args).held : '';
		host.folders.push(held);
		host.copies.push(held ? fileText(args, held) : null);
		host.onRun?.();
		const end = host.ends.shift();
		if (end) ctx.emit('log', { line: end.says });
		return Promise.resolve(end?.code ?? 0);
	},
	jobStep: () => () => Promise.resolve()
}));
vi.mock('../registry-accounts.ts', async (actual) => ({
	...(await actual<object>()),
	composeEnv: () => Promise.resolve({})
}));

import { bindLoopback } from './docker.ts';
import { HeldProject } from './compose-held.ts';
import { rawDangers, strayPaths } from './compose-judge.ts';
import { strayMounts } from './stray-mounts.ts';
import { pullPause } from './pull-retry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { callOp } from './op-call.ts';
import { wholeConfig } from './docker-compose.ts';

const port = (o: Record<string, unknown>) => ({ mode: 'ingress', protocol: 'tcp', ...o });
const STACK = {
	services: {
		web: {
			image: 'nginx',
			ports: [
				port({ target: 80, published: '18080' }),
				port({ target: 81, published: '18081', host_ip: '127.0.0.1' }),
				port({ target: 82, published: '18082', host_ip: '0.0.0.0' }),
				port({ target: 53, published: '5353', protocol: 'udp' }),
				port({ target: 8443 })
			]
		},
		db: { image: 'postgres' },
		'my.svc': { image: 'x', ports: [port({ target: 1, published: '1', name: 'a$b' })] }
	}
};
const SHOP = realpathSync(mkdtempSync(join(tmpdir(), 'atc-stack-')));
afterAll(() => rmSync(SHOP, { recursive: true, force: true }));
const put = (name: string, text: string) => writeFileSync(join(SHOP, name), text);
const call = {
	project: 'shop',
	dir: SHOP,
	file: 'compose.yaml',
	removeVolumes: false
};

beforeEach(() => {
	host.config = STACK;
	host.overrides = true;
	host.broken = false;
	host.readsBack = true;
	host.keepsEnvFiles = true;
	host.pullHelp = '--ignore-buildable --policy string';
	host.asked = [];
	host.ran = [];
	host.ends = [];
	host.absent = [];
	host.folders = [];
	put('compose.yaml', 'services: {}\n');
	host.copies = [];
	host.configOf = undefined;
});

describe('published ports that name no address', () => {
	// a Compose that cannot be handed its own resolved file: the ports are bound by a second file
	const old = () => (host.readsBack = false);
	it('are found, and those with an address of their own are left as written', () => {
		const { ports, override } = bindLoopback(STACK);
		expect(ports).toEqual([
			{ service: 'web', port: '18080/tcp' },
			{ service: 'web', port: '5353/udp' },
			{ service: 'web', port: 'a free port to 8443/tcp' },
			{ service: 'my.svc', port: '1/tcp' }
		]);
		const lines = override!.split('\n');
		expect(lines[0]).toBe('services:');
		expect(lines[1]).toBe('  "web":');
		expect(lines[2]).toBe('    ports: !override');
		// the whole list of the service, in its order, each as one mapping
		const web = lines.slice(3, 8).map((l) => JSON.parse(l.replace(/^ {6}- /, '')) as object);
		expect(web).toEqual([
			port({ target: 80, published: '18080', host_ip: '127.0.0.1' }),
			port({ target: 81, published: '18081', host_ip: '127.0.0.1' }),
			port({ target: 82, published: '18082', host_ip: '0.0.0.0' }),
			port({ target: 53, published: '5353', protocol: 'udp', host_ip: '127.0.0.1' }),
			port({ target: 8443, host_ip: '127.0.0.1' })
		]);
		// a `$` would be a variable of the file
		expect(override).toContain('"name":"a$$b"');
		expect(override).toContain('  "my.svc":');
		expect(override).not.toContain('db');
	});

	it('are none in a file that binds every port itself', () => {
		for (const config of [
			{},
			{ services: { a: { image: 'x' } } },
			{ services: { a: { ports: [port({ target: 80, published: '80', host_ip: '::1' })] } } }
		])
			expect(bindLoopback(config)).toEqual({ ports: [], override: null, model: config });
	});

	it('are bound to 127.0.0.1 when the stack is made or started', async () => {
		old();
		for (const verb of ['up', 'create'] as const) {
			host.ran = [];
			const lines: string[] = [];
			const r = await callOp('docker.compose', { ...call, verb }, (_e, d) =>
				lines.push((d as { line: string }).line)
			);
			expect(r.loopback).toEqual([
				'web 18080/tcp',
				'web 5353/udp',
				'web a free port to 8443/tcp',
				'my.svc 1/tcp'
			]);
			expect(r.open).toBeUndefined();
			const [ran] = host.ran;
			// the second file comes on the standard input, after the stack's own
			expect(ran!.args.slice(0, 9)).toEqual([
				'compose',
				'-p',
				'shop',
				'--project-directory',
				SHOP,
				'-f',
				join(SHOP, 'compose.yaml'),
				'-f',
				'-'
			]);
			expect(ran!.input).toBe(bindLoopback(STACK).override);
			expect(lines.filter((l) => l.includes('bound to 127.0.0.1'))).toHaveLength(4);
		}
	});

	it('are named before anything is started, and the other verbs change nothing', async () => {
		old();
		const r = await callOp('docker.compose', { ...call, verb: 'config' });
		expect(r.loopback).toHaveLength(4);
		expect(host.ran).toEqual([]);
		for (const verb of ['pull'] as const) {
			host.ran = [];
			const quiet = await callOp('docker.compose', { ...call, verb });
			expect(quiet.loopback).toBeUndefined();
			expect(host.ran[0]!.args).not.toContain('-');
			expect(host.ran[0]!.input).toBeUndefined();
		}
	});

	it('leave a file without such ports to run as it always did', async () => {
		old();
		host.config = {
			services: { a: { ports: [port({ target: 80, published: '80', host_ip: '127.0.0.1' })] } }
		};
		const r = await callOp('docker.compose', { ...call, verb: 'up' });
		expect(r).toEqual({ ok: true, output: '' });
		expect(host.ran[0]!.args).not.toContain('-');
		expect(host.ran[0]!.input).toBeUndefined();
	});

	it('are said to be open where the Compose at hand cannot bind them', async () => {
		// before 2.24.4 the second list is added to the first: every port would be there twice
		old();
		host.overrides = false;
		const lines: string[] = [];
		const r = await callOp('docker.compose', { ...call, verb: 'up' }, (_e, d) =>
			lines.push((d as { line: string }).line)
		);
		expect(r.open).toHaveLength(4);
		expect(r.loopback).toBeUndefined();
		expect(host.ran[0]!.input).toBeUndefined();
		expect(host.ran[0]!.args).not.toContain('-');
		expect(
			lines.filter((l) => l.startsWith('!! ') && l.includes('open on every address'))
		).toHaveLength(4);
	});

	it('asks Compose what the two files give together before it relies on them', async () => {
		old();
		await callOp('docker.compose', { ...call, verb: 'up' });
		const probe = host.asked.find((a) => a.input !== undefined && a.args.includes('--format'));
		expect(probe!.args).toEqual(expect.arrayContaining(['-f', '-', 'config', '--format', 'json']));
		expect(probe!.input).toBe(bindLoopback(STACK).override);
	});
});

// regression: every verb read and judged the file first, so a stack whose file had come to be
// refused, or no longer parsed, could not be stopped or removed
describe('a stack whose file is refused or broken', () => {
	const refused = { services: { a: { image: 'x', privileged: true } } };
	const byName = ['compose', '-p', 'shop', '--progress', 'plain'];

	it('is judged with the values of another file when one is named', async () => {
		await callOp('docker.compose', { ...call, verb: 'config', envFile: '.env-new-0a1b' });
		expect(host.asked[0]!.args.slice(0, 9)).toEqual([
			'compose',
			'-p',
			'shop',
			'--project-directory',
			SHOP,
			'--env-file',
			join(SHOP, '.env-new-0a1b'),
			'-f',
			join(SHOP, 'compose.yaml')
		]);
		await expect(
			callOp('docker.compose', { ...call, verb: 'config', envFile: '../x' })
		).rejects.toThrow();
	});

	it('is not made or started, and its images are not brought', async () => {
		host.config = refused;
		for (const verb of ['up', 'create', 'pull', 'config'] as const)
			await expect(callOp('docker.compose', { ...call, verb })).rejects.toMatchObject({
				code: 'forbidden'
			});
		host.broken = true;
		await expect(callOp('docker.compose', { ...call, verb: 'up' })).rejects.toMatchObject({
			code: 'bad_request'
		});
		expect(host.ran).toEqual([]);
	});

	it('is still stopped, removed, started again and listed: by the name of its project', async () => {
		for (const state of [
			{ config: refused, broken: false },
			{ config: STACK, broken: true }
		]) {
			host.config = state.config;
			host.broken = state.broken;
			host.ran = [];
			host.asked = [];
			await callOp('docker.compose', { ...call, verb: 'down', removeVolumes: true });
			await callOp('docker.compose', { ...call, verb: 'down' });
			await callOp('docker.compose', { ...call, verb: 'restart' });
			expect(host.ran.map((r) => r.args)).toEqual([
				[...byName, 'down', '-v'],
				[...byName, 'down'],
				[...byName, 'stop'],
				[...byName, 'start']
			]);
			await callOp('docker.compose', { ...call, verb: 'ps' });
			// the file was not read for any of them
			expect(host.asked.map((a) => a.args)).toEqual([
				[...byName, 'ps', '--all', '--format', 'json']
			]);
		}
	});
});

// regression: the file was read once to be judged and once more to be started
describe('what is started', () => {
	const onInput = [
		'compose',
		'-p',
		'shop',
		'--project-directory',
		SHOP,
		'-f',
		'-',
		'--progress',
		'plain'
	];
	type Model = { services: Record<string, { ports?: { host_ip?: string }[] }> };

	it('is the resolved file that was judged, with its ports bound, not the file read again', async () => {
		for (const verb of ['up', 'create'] as const) {
			host.ran = [];
			const lines: string[] = [];
			const r = await callOp('docker.compose', { ...call, verb }, (_e, d) =>
				lines.push((d as { line: string }).line)
			);
			const [ran] = host.ran;
			expect(ran!.args).toEqual([
				...onInput,
				...(verb === 'up' ? ['up', '-d', '--remove-orphans'] : ['create'])
			]);
			const model = JSON.parse(ran!.input!) as Model;
			expect(model.services.web!.ports!.map((p) => p.host_ip)).toEqual([
				'127.0.0.1',
				'127.0.0.1',
				'0.0.0.0',
				'127.0.0.1',
				'127.0.0.1'
			]);
			// everything else is as it was judged
			expect({ ...model.services, web: 0, 'my.svc': 0 }).toEqual({
				...STACK.services,
				web: 0,
				'my.svc': 0
			});
			expect(r.loopback).toHaveLength(4);
			expect(r.open).toBeUndefined();
			expect(lines.filter((l) => l.includes('bound to 127.0.0.1'))).toHaveLength(4);
		}
	});

	it('is the file as it is for a Compose that does not read its resolved file back the same', async () => {
		host.readsBack = false;
		const lines: string[] = [];
		await callOp('docker.compose', { ...call, verb: 'up' }, (_e, d) =>
			lines.push((d as { line: string }).line)
		);
		expect(host.ran[0]!.args).toContain(join(SHOP, 'compose.yaml'));
		expect(host.copies).toEqual(['services: {}\n']);
		// nothing of it stays
		expect(existsSync(host.folders[0]!)).toBe(false);
		expect(lines.join('\n')).toContain('does not read its own resolved file back the same way');
	});

	// regression: a changed file was started without anybody having looked at it; and the text that
	// was judged was not always the one Compose resolved
	it('is what was judged, whatever is put in the folder meanwhile', async () => {
		const safe = { services: { web: { image: 'nginx' } } };
		const root = { services: { web: { image: 'nginx', privileged: true } } };
		host.readsBack = false;
		host.configOf = (text) => {
			put('compose.yaml', 'privileged');
			return text.includes('privileged') ? root : safe;
		};
		put('compose.yaml', 'fine');
		await callOp('docker.compose', { ...call, verb: 'up' });
		expect(readFileSync(join(SHOP, 'compose.yaml'), 'utf8')).toBe('privileged');
		expect(host.copies).toEqual(['fine']);
		host.ran = [];
		await expect(callOp('docker.compose', { ...call, verb: 'up' })).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect(host.ran).toEqual([]);
	});

	it('is refused where the files cannot be held', async () => {
		host.noView = true;
		await expect(callOp('docker.compose', { ...call, verb: 'up' })).rejects.toThrow(
			'could not be held while Compose reads them'
		);
		host.noView = false;
		expect(host.asked).toEqual([]);
		expect(host.ran).toEqual([]);
	});

	it('brings images as a step of its own: all for an update, the missing ones for a start', async () => {
		await callOp('docker.compose', { ...call, verb: 'pull' });
		await callOp('docker.compose', { ...call, verb: 'pull', missing: true });
		expect(host.ran.map((r) => r.args.slice(onInput.length))).toEqual([
			['pull', '--ignore-buildable'],
			['pull', '--ignore-buildable', '--policy', 'missing']
		]);
		expect(host.ran.every((r) => r.input !== undefined)).toBe(true);
		// a Compose that knows neither flag
		host.ran = [];
		host.pullHelp = 'Usage: docker compose pull';
		await callOp('docker.compose', { ...call, verb: 'pull' });
		await callOp('docker.compose', { ...call, verb: 'pull', missing: true });
		expect(host.ran.map((r) => r.args.slice(onInput.length))).toEqual([['pull']]);
	});

	// 2026-12-25: one "retry-after: 1ms" of a registry ended the installation of an app
	it('brings images again when the registry had a passing trouble, not when there is no such image', async () => {
		pullPause.ms = [1, 1];
		const busy = {
			code: 1,
			says: 'error from registry: retry-after: 1.08ms, allowed: 44000/minute'
		};
		host.ends = [busy];
		await callOp('docker.compose', { ...call, verb: 'pull' });
		expect(host.ran).toHaveLength(2);
		host.ran = [];
		host.ends = [busy, busy, busy];
		await expect(callOp('docker.compose', { ...call, verb: 'pull' })).rejects.toThrow(
			'docker compose pull exited with 1'
		);
		expect(host.ran).toHaveLength(3);
		host.ran = [];
		host.ends = [{ code: 1, says: 'manifest for nginx:nope not found: manifest unknown' }];
		await expect(callOp('docker.compose', { ...call, verb: 'pull' })).rejects.toThrow();
		expect(host.ran).toHaveLength(1);
	});

	it('builds as a step of its own, and only a file that builds something', async () => {
		await callOp('docker.compose', { ...call, verb: 'build' });
		expect(host.ran).toEqual([]);
		host.config = { services: { app: { build: { context: join(SHOP, 'app') } } } };
		await callOp('docker.compose', { ...call, verb: 'build' });
		expect(host.ran.map((r) => r.args.slice(onInput.length))).toEqual([['build']]);
	});
});

// Found by the real-Docker test on the CI runner (1.62.14): its Compose resolves `env_file` away,
// so the resolved file had nothing left to judge and a link out of the project was read as root.
describe('the files a service takes its values from', () => {
	const made: string[] = [];
	const project = (compose: string): string => {
		const base = mkdtempSync(join(tmpdir(), 'atc-compose-test-'));
		made.push(base);
		mkdirSync(join(base, 'p'));
		writeFileSync(join(base, 'p', 'compose.yaml'), compose);
		writeFileSync(join(base, 'outside.env'), 'SECRET=1\n');
		return join(base, 'p');
	};
	const stack = (dir: string) => ({ ...call, dir, verb: 'config' as const });
	const raw = async (dir: string): Promise<string[]> => {
		const held = await HeldProject.of(dir);
		return rawDangers(held, ['compose.yaml', '.env']).finally(() => held.close());
	};
	afterEach(() => {
		for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it('are judged in the file itself: outside the project, or a link out of it', async () => {
		const out = project('services:\n  web:\n    image: a\n    env_file: ../outside.env\n');
		expect(await raw(out)).toEqual(['web: env_file: outside the project (../outside.env)']);
		const linked = project('services:\n  web:\n    image: a\n    env_file: [app.env]\n');
		symlinkSync(join(linked, '..', 'outside.env'), join(linked, 'app.env'));
		expect(await raw(linked)).toEqual(['app.env: a link out of the project']);
		host.keepsEnvFiles = false;
		await expect(callOp('docker.compose', stack(linked))).rejects.toThrow(
			'app.env: a link out of the project'
		);
	});

	// regression: Compose starts the paths of an included file at its `project_directory`; the file
	// of the same name beside it was looked at instead
	it('are looked for where Compose looks for them, in every file the stack is made of', async () => {
		const dir = project(
			'include:\n  - path: parts/web.yaml\n    project_directory: alt\nservices: {}\n'
		);
		for (const d of ['parts', 'alt']) mkdirSync(join(dir, d));
		writeFileSync(join(dir, 'parts/web.yaml'), 'services:\n  w:\n    env_file: v.env\n');
		writeFileSync(join(dir, 'parts/v.env'), 'A=1\n');
		symlinkSync('../../outside.env', join(dir, 'alt/v.env'));
		expect(await raw(dir)).toEqual(['alt/v.env: a link out of the project']);
		// the values an included file gets without naming any
		rmSync(join(dir, 'alt/v.env'));
		symlinkSync('../../outside.env', join(dir, 'alt/.env'));
		expect(await raw(dir)).toEqual(['alt/.env: a link out of the project']);
	});

	it('are held as they were read: a link in the project too, and that one is not there', async () => {
		const dir = project('services: {}\n');
		mkdirSync(join(dir, 'envs'));
		writeFileSync(join(dir, 'envs/prod'), 'A=1\n');
		symlinkSync('envs', join(dir, 'now'));
		const held = await HeldProject.of(dir);
		const { root } = held;
		expect(String(await held.take(`${root}/now/prod`))).toBe('A=1\n');
		expect(await held.take(`${root}/now/none`)).toBeNull();
		expect(host.absent).toEqual(['none']);
		writeFileSync(join(dir, 'envs/prod'), 'A=2\n');
		writeFileSync(join(dir, 'envs/none'), 'B=2\n');
		expect(String(await held.take(`${root}/now/prod`))).toBe('A=1\n');
		expect(await held.take(`${root}/now/none`)).toBeNull();
		const layer = join(unwrap(held.inside('docker', []).args).held, 'layer');
		expect(readFileSync(join(layer, 'now/prod'), 'utf8')).toBe('A=1\n');
		symlinkSync('round', join(dir, 'round'));
		await expect(held.take(`${root}/round`)).rejects.toThrow('leads nowhere');
		await expect(held.take(`${root}/envs`)).rejects.toThrow('not a file');
		await held.close();
		expect(existsSync(layer)).toBe(false);
	});

	// regression: a file with a second name was read again under that name; the later content was
	// judged and the earlier one given to Compose
	it('have one content under all their names, whenever it is asked for', async () => {
		const dir = project('services: {}\n');
		writeFileSync(join(dir, 'real'), 'A=1\n');
		symlinkSync('real', join(dir, 'other'));
		symlinkSync('gone', join(dir, 'lost'));
		const held = await HeldProject.of(dir);
		const { root } = held;
		const both = [held.take(`${root}/other`), held.take(`${root}/real`)];
		expect((await Promise.all(both)).map(String)).toEqual(['A=1\n', 'A=1\n']);
		expect(await held.take(`${root}/lost`)).toBeNull();
		writeFileSync(join(dir, 'real'), 'A=2\n');
		writeFileSync(join(dir, 'gone'), 'B=2\n');
		expect(String(await held.take(`${root}/./real`))).toBe('A=1\n');
		expect(await held.take(`${root}/gone`)).toBeNull();
		expect(host.absent).toEqual(['gone']);
		// a held link that is a file now is not taken at all
		rmSync(join(dir, 'other'));
		writeFileSync(join(dir, 'other'), 'A=3\n');
		await expect(held.take(`${root}/./other`)).rejects.toThrow('changed while it was read');
		await held.close();
	});

	it('named by a variable, only for a Compose that says which file it read', async () => {
		const dir = project('services:\n  web:\n    image: a\n    env_file: ${ENV_FILE}\n');
		await expect(callOp('docker.compose', stack(dir))).resolves.toMatchObject({ ok: true });
		host.keepsEnvFiles = false;
		await expect(callOp('docker.compose', stack(dir))).rejects.toThrow(
			'web: env_file: has a variable in it, and this Docker Compose does not say which file it reads'
		);
	});

	// regression: a container that has the folder of its stack mounted could put a link in the
	// place of another mount, and the next start gave it the folder of the server
	it('are looked at for links out of the project wherever a path is handed over', async () => {
		const dir = project('services: {}\n');
		mkdirSync(join(dir, 'data'));
		symlinkSync(join(dir, '..'), join(dir, 'conf'));
		symlinkSync('/etc/not-there-yet', join(dir, 'later'));
		symlinkSync('data', join(dir, 'alias'));
		symlinkSync('round', join(dir, 'round'));
		const bind = (path: string) => ({ type: 'bind', source: join(dir, path) });
		const fine = {
			services: {
				web: {
					image: 'a',
					volumes: [
						bind('data'),
						bind('alias/new/deep'),
						bind(''),
						{ type: 'volume', source: 'v' }
					],
					build: { context: 'https://example.com/a.git', dockerfile: 'Dockerfile' }
				}
			},
			volumes: { v: {}, nfs: { driver_opts: { type: 'nfs', device: ':/srv' } } }
		};
		expect(await strayPaths(fine, dir)).toEqual([]);
		const bad = {
			services: {
				web: {
					volumes: [bind('conf'), bind('conf/new/deep'), bind('later'), bind('round')],
					build: {
						context: dir,
						dockerfile: 'conf/Dockerfile',
						additional_contexts: { x: './conf' }
					}
				},
				job: { pre_start: [{ volumes: [bind('conf')] }], label_file: ['conf/x'] }
			},
			volumes: { v: { driver_opts: { type: 'none', o: 'bind', device: join(dir, 'conf') } } },
			secrets: { key: { file: './conf/key' } }
		};
		expect((await strayPaths(bad, dir)).map((d) => d.split(' is a link')[0])).toEqual([
			'web: bind mount',
			'web: bind mount',
			'web: bind mount',
			'web: bind mount',
			'web: build context',
			'web: dockerfile',
			'job: bind mount',
			'volume v',
			'secrets key: file',
			'job: label_file'
		]);
		// security review of 1.68.11: a name with a colon passed for an address wherever it stood
		symlinkSync('/etc', join(dir, 'a:b'));
		expect(await strayPaths({ services: { web: { volumes: [bind('a:b')] } } }, dir)).toHaveLength(
			1
		);
		expect(
			await strayPaths({ services: { web: { build: { context: 'https://x.test/y.git' } } } }, dir)
		).toEqual([]);
		// a restart makes no container, but Docker follows the links of the mounts again
		const mount = (Source: string, Type = 'bind') => ({ Type, Source });
		expect(
			await strayMounts(
				[
					mount(join(dir, 'conf')),
					mount(join(dir, 'fresh')),
					mount('/srv/other'),
					mount('v', 'volume')
				],
				dir
			)
		).toEqual([`bind mount is a link out of the project (${join(dir, 'conf')})`]);
		// `..` after a link counts from where the link leads
		mkdirSync(join(dir, 'data/deep'));
		symlinkSync('data/deep', join(dir, 'low'));
		symlinkSync('../../../gone', join(dir, 'data/deep/up'));
		const device = (path: string) => ({
			volumes: { v: { driver_opts: { type: 'none', o: 'bind', device: `${dir}/${path}` } } }
		});
		expect(await strayPaths(device('low/../fine'), dir)).toEqual([]);
		expect(await strayPaths(device('later/../x'), dir)).toHaveLength(1);
		expect(await strayPaths(device('low/up'), dir)).toHaveLength(1);
		// a name that is no text: read as one it would be another file
		symlinkSync(Buffer.from([0x6f, 0x64, 0x64, 0xff]), join(dir, 'bytes'));
		expect(await strayPaths(device('bytes'), dir)).toHaveLength(1);
		// a link by way of a folder that is not there, and one written with a slash at its end
		symlinkSync('/etc/not-there-yet', join(dir, 'x'));
		symlinkSync('missing/../x', join(dir, 'way'));
		symlinkSync('x/', join(dir, 'slash'));
		symlinkSync(`${dir}/x/`, join(dir, 'whole'));
		for (const path of ['way', 'slash', 'whole', 'way/', 'slash/deep', 'missing/../way'])
			expect(await strayPaths(device(path), dir), path).toHaveLength(1);
		// regression: written in another way it is the same path
		for (const odd of [
			`${dir}//conf`,
			`${dir}/./conf`,
			`${dirname(dir)}/x/../${basename(dir)}/conf`
		])
			expect(await strayMounts([mount(odd)], `${dir}/`), odd).toHaveLength(1);
		host.mounts = [mount(join(dir, 'conf'))];
		host.ran = [];
		const restart = callOp('docker.compose', { ...call, dir, verb: 'restart' });
		await expect(restart).rejects.toMatchObject({ code: 'forbidden' });
		expect(host.ran).toEqual([]);
		// regression: a link put there while the project was going down is seen before the start
		host.mounts = [];
		host.onRun = () => (host.mounts = [mount(join(dir, 'conf'))]);
		await expect(callOp('docker.compose', { ...call, dir, verb: 'restart' })).rejects.toMatchObject(
			{ code: 'forbidden' }
		);
		expect(host.ran.map((r) => r.args.at(-1))).toEqual(['stop']);
		host.onRun = undefined;
		host.mounts = [];
	});
});

// regression: a resolved file past 256 KB was cut in the middle, and was no JSON any more
describe('the resolved file', () => {
	const file = (n: number, pad?: number) =>
		JSON.stringify({ services: { web: { labels: { x: 'a'.repeat(n) } } } }, null, pad);
	it('goes whole, without its spaces when it is long, or not at all', () => {
		expect(wholeConfig(file(300_000, 2))).toBe(file(300_000, 2));
		const many = {
			services: Object.fromEntries(Array.from({ length: 60_000 }, (_, i) => [i, {}]))
		};
		const dense = wholeConfig(JSON.stringify(many, null, 10));
		expect(JSON.parse(dense)).toEqual(many);
		expect(() => wholeConfig(file(20_000_000))).toThrow('too large');
	});
});
