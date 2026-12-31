// regression: a stack's `ports: "8080:80"` was open on every address of the server, past the
// firewall, while the installation said published ports stay inside. The daemon's `ip` covers its
// own bridge only; every Compose project has a network of its own.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { pullPause } from './pull-retry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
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
