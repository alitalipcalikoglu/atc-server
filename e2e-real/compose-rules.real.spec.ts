// What a stack's Compose file may ask for, on the real Docker Compose and with the agent's
// operations as they are in this checkout: what is started is the file that was judged, with its
// ports bound; another file is taken in only when it is one of the project; a template is reviewed
// as Compose resolves it, whichever way a setting is written; a service that does not stay up can
// be told from one that does. Everything made here carries the `atc-real-test-` prefix and is
// removed at the end, also on failure.
import {
	lstatSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { findingsOf } from '#lib/server/store/compose-review.js';
import { checkoutAgent, docker, quietly } from './lib.js';

const PROJECT = 'atc-real-test-rules';
const IMAGE = 'busybox:stable';
const base = mkdtempSync(join(tmpdir(), 'atc-real-test-rules-'));
let here: AgentLike;
let n = 0;

/** A project folder of its own with these files; `compose.yaml` is the stack's file. */
const project = (files: Record<string, string>): string => {
	const dir = join(base, `p${n++}`);
	mkdirSync(dir);
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(dir, name, '..'), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	return dir;
};
const compose = (
	dir: string,
	verb: 'up' | 'down' | 'pull' | 'build' | 'ps' | 'config',
	more: { missing?: boolean } = {},
	onLine?: (line: string) => void
) =>
	here.call(
		'docker.compose',
		{ project: PROJECT, dir, file: 'compose.yaml', verb, removeVolumes: true, ...more },
		{
			timeoutMs: 300_000,
			onEvent: (_e, data) => onLine?.((data as { line?: string }).line ?? '')
		}
	);
const refused = async (files: Record<string, string>): Promise<string> => {
	const r = await compose(project(files), 'config').then(
		() => 'allowed',
		(e: unknown) => (e as { code?: string; message: string }).code + ': ' + (e as Error).message
	);
	return r;
};
const sleeper = (more = ''): string =>
	`services:\n  web:\n    image: ${IMAGE}\n    command: ["sleep", "600"]\n${more}`;

beforeAll(async () => {
	here = await checkoutAgent();
	await import('../agent/src/ops/all.js');
	docker('pull', '-q', IMAGE);
});
afterAll(() => {
	quietly(() => docker('compose', '-p', PROJECT, 'down', '-v', '--remove-orphans'));
	rmSync(base, { recursive: true, force: true });
});

describe('a stack on the real Docker Compose', () => {
	it('is started from the file that was judged, with the ports that name no address bound', async () => {
		const dir = project({
			'compose.yaml': sleeper(
				'    environment:\n      LITERAL: "a$$b"\n    ports:\n      - "18471:80"\n      - "0.0.0.0:18472:80"\n'
			)
		});
		const lines: string[] = [];
		await compose(dir, 'pull', { missing: true });
		await compose(dir, 'build');
		const up = await compose(dir, 'up', {}, (l) => lines.push(l));
		expect(up.loopback).toEqual(['web 18471/tcp']);
		expect(up.open).toBeUndefined();
		// not the fallback for a Compose that cannot be handed its own resolved file
		expect(lines.join('\n')).not.toContain('started from the file as it is');
		const ports = docker('port', `${PROJECT}-web-1`).split('\n').sort();
		expect(ports).toEqual(['80/tcp -> 0.0.0.0:18472', '80/tcp -> 127.0.0.1:18471']);
		// a `$` written out stays one
		expect(docker('exec', `${PROJECT}-web-1`, 'printenv', 'LITERAL')).toBe('a$b');
		// a second start of the same file leaves the container as it is
		const id = docker('inspect', '-f', '{{.Id}}', `${PROJECT}-web-1`);
		await compose(dir, 'up');
		expect(docker('inspect', '-f', '{{.Id}}', `${PROJECT}-web-1`)).toBe(id);
		const ps = await compose(dir, 'ps');
		expect(ps.services).toEqual([
			{
				service: 'web',
				name: `${PROJECT}-web-1`,
				state: 'running',
				exitCode: 0,
				health: null,
				restarts: 0
			}
		]);
		await compose(dir, 'down');
	});

	it('tells a service that is started over and over, and one that ended with an error', async () => {
		const dir = project({
			'compose.yaml': `services:\n  loop:\n    image: ${IMAGE}\n    command: ["sh", "-c", "exit 3"]\n    restart: always\n  once:\n    image: ${IMAGE}\n    command: ["sh", "-c", "exit 4"]\n  done:\n    image: ${IMAGE}\n    command: ["true"]\n`
		});
		await compose(dir, 'up');
		const look = async () => {
			const { services = [] } = await compose(dir, 'ps');
			return Object.fromEntries(services.map((s) => [s.service, s]));
		};
		await expect
			.poll(async () => (await look()).loop?.restarts, { timeout: 30_000, interval: 300 })
			.toBeGreaterThan(0);
		const by = await look();
		expect(by.once).toMatchObject({ state: 'exited', exitCode: 4, restarts: 0 });
		expect(by.done).toMatchObject({ state: 'exited', exitCode: 0 });
		await compose(dir, 'down');
	});

	it('takes in another file only when it is a file of the project', async () => {
		const part = `services:\n  extra:\n    image: ${IMAGE}\n`;
		expect(
			await refused({
				'compose.yaml': `include:\n  - parts/extra.yaml\n${sleeper()}`,
				'parts/extra.yaml': part
			})
		).toBe('allowed');
		expect(
			await refused({
				'compose.yaml': `${sleeper('    extends:\n      file: base.yaml\n      service: base\n')}`,
				'base.yaml': `services:\n  base:\n    image: ${IMAGE}\n`
			})
		).toBe('allowed');
		writeFileSync(join(base, 'outside.yaml'), part);
		writeFileSync(join(base, 'outside.env'), 'SECRET=from-outside\n');
		for (const [text, why] of [
			[`include:\n  - ../outside.yaml\n${sleeper()}`, 'include: outside the project'],
			[`include:\n  - ${base}/outside.yaml\n${sleeper()}`, 'include: outside the project'],
			[
				`include:\n  - https://github.com/docker/awesome-compose.git\n${sleeper()}`,
				'include: not a file of the project'
			],
			[
				`include:\n  - path: parts/extra.yaml\n    env_file: ../outside.env\n${sleeper()}`,
				'include: env_file: outside the project'
			],
			[
				`include:\n  - path: parts/extra.yaml\n    project_directory: ${base}\n${sleeper()}`,
				'include: project_directory: outside the project'
			],
			[
				sleeper('    extends:\n      file: ../outside.yaml\n      service: extra\n'),
				'web: extends: outside the project'
			]
		] as const) {
			const said = await refused({ 'compose.yaml': text, 'parts/extra.yaml': part });
			expect(said, text).toContain('forbidden');
			expect(said, text).toContain(why);
		}
		// a file of the project that is a link out of it
		const linked = project({ 'compose.yaml': `include:\n  - parts.yaml\n${sleeper()}` });
		symlinkSync(join(base, 'outside.yaml'), join(linked, 'parts.yaml'));
		await expect(compose(linked, 'config')).rejects.toThrow(
			'parts.yaml: a link out of the project'
		);
		const env = project({ 'compose.yaml': sleeper('    env_file: [app.env]\n') });
		symlinkSync(join(base, 'outside.env'), join(env, 'app.env'));
		await expect(compose(env, 'config')).rejects.toThrow('app.env: a link out of the project');
		const dot = project({ 'compose.yaml': sleeper() });
		symlinkSync(join(base, 'outside.env'), join(dot, '.env'));
		await expect(compose(dot, 'config')).rejects.toThrow('.env: a link out of the project');
	});

	// The files a stack is put together from are read several times by Compose: what is swapped
	// between two of them must not get in. A program goes on swapping while the stack is started.
	it('starts what was judged, whatever its files are changed to meanwhile', async () => {
		const good = {
			'compose.yaml': `include:\n  - parts/extra.yaml\n${sleeper('    env_file: [envs/app.env]\n    environment: ["DOT=${DOT}"]\n    extends: { file: parts/base.yaml, service: base }\n    volumes: ["./data:/data"]\n')}`,
			'parts/extra.yaml': `services:\n  extra:\n    image: ${IMAGE}\n    command: ["sleep", "600"]\n    environment: ["LATE=\${LATE:-none}"]\n`,
			'parts/base.yaml': `services:\n  base:\n    image: ${IMAGE}\n    env_file: base.env\n`,
			'parts/base.env': 'BASE=good\n',
			'envs/app.env': 'APP=good\n',
			'.env': 'DOT=good\n',
			'data/here': 'yes\n'
		};
		const evil: Record<string, string> = {
			'compose.yaml': sleeper('    privileged: true\n'),
			'parts/extra.yaml': `services:\n  extra:\n    image: ${IMAGE}\n    privileged: true\n`,
			'parts/base.env': 'BASE=evil\n',
			'envs/app.env': 'APP=evil\n',
			'.env': 'DOT=evil\n',
			// was not there
			'parts/.env': 'LATE=evil\n'
		};
		const names = [...new Set([...Object.keys(good), ...Object.keys(evil)])].filter(
			(name) => name !== 'data/here'
		);
		/** Whether the agent holds its copy of every file by now (one that is not there included). */
		const allHeld = () =>
			readdirSync(tmpdir())
				.filter((f) => f.startsWith('atc-compose-'))
				.some((f) =>
					names.every((name) =>
						lstatSync(join(tmpdir(), f, 'layer', name), { throwIfNoEntry: false })
					)
				);
		let swapped = 0;
		for (let turn = 0; turn < 4; turn++) {
			const dir = project(good);
			// Half of the turns swap while the files are still read: what is started was judged then,
			// whichever of the two it is. The others swap once all of them are held.
			const early = turn % 2 === 0;
			const from = Date.now() + 30 + turn * 60;
			const later = setInterval(() => {
				if (Date.now() < from || (!early && !allHeld())) return;
				clearInterval(later);
				swapped++;
				for (const [name, text] of Object.entries(evil)) {
					rmSync(join(dir, name), { force: true });
					writeFileSync(join(dir, name), text);
				}
			}, 5);
			const said = await compose(dir, 'up').then(
				() => 'started',
				(e: unknown) => (e as Error).message
			);
			clearInterval(later);
			if (said !== 'started') {
				// read after the swap: refused, never started
				expect(said).toMatch(/privileged|changed while it was read/);
				expect(early).toBe(true);
				continue;
			}
			const of = (service: string, format: string) =>
				docker('inspect', '-f', format, `${PROJECT}-${service}-1`);
			for (const service of ['web', 'extra'])
				expect(of(service, '{{.HostConfig.Privileged}}')).toBe('false');
			const env = of('web', '{{json .Config.Env}}') + of('extra', '{{json .Config.Env}}');
			if (!early)
				for (const v of ['APP=good', 'BASE=good', 'DOT=good', 'LATE=none'])
					expect(env).toContain(v);
			expect(docker('exec', `${PROJECT}-web-1`, 'cat', '/data/here')).toBe('yes');
			await compose(dir, 'down');
		}
		expect(swapped).toBeGreaterThan(1);
		expect(readdirSync(tmpdir()).filter((f) => f.startsWith('atc-compose-'))).toEqual([]);
	});

	it('builds from the folder of the stack, the files it holds included', async () => {
		const dir = project({
			'compose.yaml': `services:\n  web:\n    image: atc-real-test-held\n    build: .\n    env_file: [app/a.env]\n    command: ["sleep", "600"]\n`,
			Dockerfile: `FROM ${IMAGE}\nCOPY . /all\n`,
			'app/a.env': 'A=1\n',
			'app/code': 'code\n'
		});
		await compose(dir, 'build');
		expect(docker('run', '--rm', 'atc-real-test-held', 'cat', '/all/app/code')).toBe('code');
		expect(
			docker('run', '--rm', 'atc-real-test-held', 'ls', '-A', '/all').split('\n').sort()
		).toEqual(['Dockerfile', 'app', 'compose.yaml']);
		docker('rmi', 'atc-real-test-held');
	});

	it('refuses what makes a container more than a container, by the name of the setting', async () => {
		for (const [text, why] of [
			[sleeper('    privileged: true\n'), 'web: privileged'],
			[`services:\n  cloud:\n    provider:\n      type: awesomecloud\n`, 'cloud: provider'],
			[
				sleeper('    networks: [out]\nnetworks:\n  out:\n    name: host\n    external: true\n'),
				'network out: the network of the server'
			],
			[
				sleeper(
					'    volumes: ["data:/data"]\nvolumes:\n  data:\n    driver_opts:\n      type: none\n      o: bind\n      device: /etc\n'
				),
				'volume data: outside the project (/etc)'
			],
			[
				sleeper(
					'    volumes: ["db:/db"]\nvolumes:\n  db:\n    name: atc-db-shop-data\n    external: true\n'
				),
				'volume db: a database of the panel'
			],
			[
				`services:\n  web:\n    image: atc-real-test-built\n    build:\n      context: .\n      ssh: [default]\n`,
				'web: build: ssh'
			],
			[
				`services:\n  web:\n    image: atc-real-test-built\n    build:\n      context: .\n      network: host\n`,
				'web: build: network: host'
			]
		] as const) {
			const said = await refused({ 'compose.yaml': text, Dockerfile: `FROM ${IMAGE}\n` });
			expect(said, text).toContain('forbidden');
			expect(said, text).toContain(why);
		}
	});
});

describe('the review of a file that is not installed', () => {
	const review = (yaml: string, env = '') =>
		here.call('docker.compose.review', { yaml, env }, { timeoutMs: 120_000 });

	it.each([
		['as a block', `services:\n  web:\n    image: ${IMAGE}\n    privileged: true\n`],
		['on one line', `services:\n  web: { image: "${IMAGE}", privileged: true }\n`],
		[
			'through an anchor',
			`x-base: &base\n  privileged: true\nservices:\n  web:\n    <<: *base\n    image: ${IMAGE}\n`
		],
		[
			'through another service of the file',
			`services:\n  base:\n    image: ${IMAGE}\n    privileged: true\n  web:\n    extends: base\n`
		]
	])('finds a setting written %s', async (_way, yaml) => {
		const r = await review(yaml);
		expect(r.error).toBeNull();
		const found = findingsOf(JSON.parse(r.resolved!), r.dir);
		expect(found.filter((f) => f.service === 'web' && f.code === 'privileged')).toHaveLength(1);
	});

	it('fills in the variables, resolves nothing that takes in other files, and leaves nothing behind', async () => {
		const r = await review(
			`services:\n  web:\n    image: ${IMAGE}\n    network_mode: \${MODE}\n    volumes: ["./conf:/conf"]\n`,
			"MODE='host'\n"
		);
		const found = findingsOf(JSON.parse(r.resolved!), r.dir).map((f) => [f.code, f.detail]);
		expect(found).toContainEqual(['host_network', '']);
		expect(found).toContainEqual(['project_path', './conf']);
		expect(existsSync(r.dir)).toBe(false);
		const remote = await review(
			`include:\n  - https://github.com/docker/awesome-compose.git\nservices: {}\n`
		);
		expect(remote.resolved).toBeNull();
		expect(remote.raw).toEqual(['takes in other files (include, or extends with a file)']);
		const broken = await review('services:\n  web: [unclosed\n');
		expect(broken.resolved).toBeNull();
		expect(broken.error).not.toBeNull();
	});
});
