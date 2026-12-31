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

import { bindLoopback } from './docker.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { callOp } from './op-call.ts';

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
