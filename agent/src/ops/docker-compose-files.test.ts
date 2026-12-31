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
import { HeldProject } from './compose-held.ts';
import { rawDangers, strayPaths } from './compose-judge.ts';
import { strayMounts } from './stray-mounts.ts';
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
import './docker-compose.ts';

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
