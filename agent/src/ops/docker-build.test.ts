// The build of an image from the files of somebody else: what root's client is told to read, and
// where the commands of the Dockerfile run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	kit: true,
	/** What each name stands for in the engine. */
	images: new Map<string, object>(),
	/** What a load brings, under which name. */
	brings: null as [string, object] | null,
	refuses: '',
	code: 0,
	onLoad: undefined as (() => void) | undefined,
	ran: [] as string[][],
	says: [] as string[]
}));
vi.mock('../exec.ts', async (actual) => ({
	...(await actual<typeof import('../exec.ts')>()),
	exec: (_bin: string, args: string[]) => {
		const ok = (stdout = '') => Promise.resolve({ stdout, stderr: '' });
		const no = (text: string) => Promise.reject(new Error(text));
		if (currentSignal()?.aborted) return no('cancelled');
		if (args[0] === 'buildx') return host.kit ? ok('v0.39') : no("unknown command 'buildx'");
		const [what, verb, ...rest] = args;
		if (verb !== 'inspect') host.ran.push(args);
		if (args.join(' ').startsWith(host.refuses || '\0')) return no('refused by the engine');
		if (what !== 'image') return ok();
		const ref = verb === 'tag' ? rest[0]! : rest.at(-1)!;
		const found = host.images.get(ref);
		if (!found) return no(`No such image: ${ref}`);
		if (verb === 'tag') host.images.set(rest[1]!, found);
		if (verb === 'rm') host.images.delete(ref);
		return ok(JSON.stringify(found));
	}
}));
vi.mock('./stream.ts', async (actual) => ({
	...(await actual<typeof import('./stream.ts')>()),
	stream: (_bin: string, args: string[], ctx: { emit: (e: string, d: unknown) => void }) => {
		host.ran.push(args);
		for (const line of host.says) ctx.emit('log', { line });
		if (args[0] === 'load' && host.code === 0 && host.brings) host.images.set(...host.brings);
		if (args[0] === 'load') host.onLoad?.();
		return Promise.resolve(host.code);
	}
}));

const { currentSignal, withSignal } = await import('../cancel.ts');
const { callOp } = await import('./op-call.ts');
await import('./docker-build.ts');

const ARCH = process.arch === 'x64' ? 'amd64' : process.arch;
const root = mkdtempSync(join(tmpdir(), 'atc-build-'));
const context = join(root, 'repo');
const tag = 'localhost/atc-build/blog:20261228-101500';
const build = (dockerfile = 'Dockerfile') =>
	callOp('docker.image.build', { context, dockerfile, tag, pull: true });

beforeEach(() => {
	rmSync(context, { recursive: true, force: true });
	mkdirSync(join(context, 'docker'), { recursive: true });
	writeFileSync(join(context, 'Dockerfile'), 'FROM scratch\n');
	Object.assign(host, {
		onLoad: undefined,
		kit: true,
		brings: null,
		refuses: '',
		code: 0,
		ran: [],
		says: []
	});
	host.images.clear();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('docker.image.build', () => {
	it('builds the folder under the limits of background work, marked as ours', async () => {
		await expect(build()).resolves.toEqual({ ok: true, image: tag, bases: {} });
		const args = host.ran[0]!;
		expect(args[args.indexOf('--cgroup-parent') + 1]).toBe('/system.slice/system-atcworker.slice');
		expect(args[args.indexOf('--label') + 1]).toBe('atc.build=1');
		expect(args).toContain('--force-rm');
		expect(args[args.indexOf('--file') + 1]).toBe(join(context, 'Dockerfile'));
		expect(args.at(-1)).toBe(context);
		// the older builder takes the name systemd knows the slice by
		host.kit = false;
		await build();
		const old = host.ran[1]!;
		expect(old[old.indexOf('--cgroup-parent') + 1]).toBe('system-atcworker.slice');
	});

	// regression: the same commit was built on whatever the name of its base stood for by then
	it('tells the images it began with, and begins with those again', async () => {
		const [one, two] = [`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`];
		host.says = [
			`#4 [internal] load metadata for docker.io/library/node:22`,
			`#5 [build 1/4] FROM docker.io/library/node:22@${one}`,
			`#5 [build 1/4] FROM docker.io/library/node:22@${one} 0.1s done`,
			`#6 [stage-1 1/2] FROM ghcr.io/a/b:1@${two}`,
			`#7 [2/4] RUN echo FROM x@${two}`
		];
		const bases = { 'docker.io/library/node:22': one, 'ghcr.io/a/b:1': two };
		await expect(build()).resolves.toMatchObject({ bases });
		expect(host.ran[0]).not.toContain('--build-context');
		const again = () =>
			callOp('docker.image.build', { context, dockerfile: 'Dockerfile', tag, pull: true, bases });
		await again();
		expect(host.ran[1]).toContain(
			`docker.io/library/node:22=docker-image://docker.io/library/node:22@${one}`
		);
		// regression: the older builder has no way to be told, and built on others without a word
		host.kit = false;
		await expect(again()).rejects.toThrow('BuildKit');
		expect(host.ran).toHaveLength(2);
		expect(await build()).not.toHaveProperty('bases');
	});

	it('says how the build ended', async () => {
		host.code = 17;
		await expect(build()).rejects.toMatchObject({ code: 'exec_failed' });
	});

	it('reads no file that is not of the repository itself', async () => {
		const secret = join(root, 'secret');
		writeFileSync(secret, 'root only');
		symlinkSync(secret, join(context, 'docker/Dockerfile'));
		await expect(build('docker/Dockerfile')).rejects.toMatchObject({ code: 'forbidden' });
		// a folder on the way that leads elsewhere
		symlinkSync(root, join(context, 'out'));
		await expect(build('out/secret')).rejects.toMatchObject({ code: 'forbidden' });
		symlinkSync(secret, join(context, '.dockerignore'));
		await expect(build()).rejects.toMatchObject({ code: 'forbidden' });
		await expect(build('none')).rejects.toMatchObject({ code: 'not_found' });
		expect(host.ran).toEqual([]);
	});

	it('takes neither a path out of the folder nor a name a registry could be asked for', async () => {
		await expect(build('../secret')).rejects.toBeDefined();
		await expect(
			callOp('docker.image.build', {
				context,
				dockerfile: 'Dockerfile',
				tag: 'nginx:1',
				pull: true
			})
		).rejects.toBeDefined();
		expect(host.ran).toEqual([]);
	});
});

describe('docker.image.load', () => {
	const file = join(root, 'image.tar');
	const load = () => callOp('docker.image.load', { path: file, tag });
	const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
	const CONFIG = { Env: ['PATH=/bin'], Cmd: ['node'], WorkingDir: '/app' };
	/** The image as an engine tells it, and as a file of `docker save` holds it. */
	const imageOf = (what: string, arch = ARCH) => {
		const layers = [Buffer.from(`${what} one`), Buffer.from(`${what} two`)];
		const ids = layers.map((l) => `sha256:${sha(l)}`);
		const facts = {
			Architecture: arch,
			Os: 'linux',
			RootFS: { Type: 'layers', Layers: ids },
			Config: { ...CONFIG, User: '', ExposedPorts: null }
		};
		const config = JSON.stringify({
			architecture: arch,
			os: 'linux',
			config: CONFIG,
			rootfs: { type: 'layers', diff_ids: ids }
		});
		return { facts, config, layers };
	};
	const mine = imageOf('mine');
	type Pack = (layer: Buffer) => Buffer;
	/** A file of `docker save`, with these names in its list and in its index. */
	const saved = (
		tags: string[][],
		names: (string | undefined)[] = [],
		extra: string[] = [],
		{ of = mine, pack = (l) => l, edit }: { of?: typeof mine; pack?: Pack; edit?: () => void } = {}
	) => {
		const at = join(root, 'saved');
		rmSync(at, { recursive: true, force: true });
		mkdirSync(join(at, 'blobs/sha256'), { recursive: true });
		const blob = (data: Buffer | string) => {
			const name = `blobs/sha256/${sha(data)}`;
			writeFileSync(join(at, name), data);
			return name;
		};
		const Config = blob(of.config);
		const Layers = of.layers.map((l) => blob(pack(l)));
		writeFileSync(
			join(at, 'manifest.json'),
			JSON.stringify(tags.map((RepoTags) => ({ Config, RepoTags, Layers })))
		);
		const manifests = names.map((name) => ({
			mediaType: 'm',
			digest: 'sha256:0',
			size: 1,
			annotations: {
				...(name && { 'io.containerd.image.name': name }),
				'org.opencontainers.image.ref.name': (name ?? tag).split(':').at(-1)
			}
		}));
		writeFileSync(join(at, 'index.json'), JSON.stringify({ schemaVersion: 2, manifests }));
		edit?.();
		execFileSync('tar', ['-cf', file, '-C', at, 'manifest.json', 'index.json', 'blobs', ...extra]);
	};
	/** The same file with a link in it, or with another list. */
	const again = (...names: string[]) =>
		execFileSync('tar', ['-cf', file, '-C', join(root, 'saved'), ...names]);
	const linked = (name: string) => {
		saved([[tag]], [tag]);
		rmSync(join(root, 'saved', name), { force: true, recursive: true });
		symlinkSync('index.json', join(root, 'saved', name));
		again(...new Set(['manifest.json', 'index.json', name]));
	};
	/** A folder of so many bytes: a reader that takes it for empty finds a second list in them. */
	const hidden = (type: string) => {
		saved([[tag]], [tag]);
		const inside = readFileSync(file);
		const head = Buffer.alloc(512);
		head.write('blobs/', 0);
		head.write('0000755\0', 100);
		head.write(`${inside.length.toString(8).padStart(11, '0')}\0`, 124);
		head.write(type, 156);
		writeFileSync(file, Buffer.concat([head, inside, inside]));
	};
	/** A header for all that follows, which GNU's reader and the engine's take differently. */
	const extended = (line: string) => {
		saved([[tag]], [tag]);
		execFileSync('tar', [
			...['--format=pax', `--pax-option=${line}`, '-cf', file],
			...['-C', join(root, 'saved'), 'manifest.json', 'index.json']
		]);
	};
	const listed = (text: string) => {
		saved([[tag]], [tag]);
		writeFileSync(join(root, 'saved', 'manifest.json'), text);
		again('manifest.json', 'index.json');
	};

	it('brings an image out of a file, and says so when it is not one for this server', async () => {
		saved([[tag]], [tag]);
		host.brings = [tag, mine.facts];
		await expect(load()).resolves.toEqual({ ok: true, image: tag });
		expect(host.ran).toEqual([['load', '--input', file]]);
		// the very same is there: nothing to do
		await expect(load()).resolves.toEqual({ ok: true, image: tag });
		expect(host.ran).toHaveLength(1);
		host.images.clear();
		host.brings = null;
		await expect(load()).rejects.toMatchObject({ code: 'not_found' });
		// a server with another processor: it is built there again, so nothing may have its name
		const strange = imageOf('mine', 's390x');
		saved([[tag]], [tag], [], { of: strange });
		host.brings = [tag, strange.facts];
		await expect(load()).rejects.toThrow('s390x');
		expect(host.images.has(tag)).toBe(false);
		host.code = 1;
		await expect(load()).rejects.toMatchObject({ code: 'exec_failed' });
	});

	const WAITS = tag.replace('atc-build', 'atc-waits');
	const AS = 'localhost/atc-build/blog:20261229-101500';
	const theirs = imageOf('theirs').facts;
	const loadAs = (more: object) => callOp('docker.image.load', { path: file, tag, ...more });

	// regression: the engine gave the name to the image of the file, whatever had it until then
	it('leaves another image its name, and gives the one of the file its own', async () => {
		saved([[tag]], [tag]);
		host.images.set(tag, theirs);
		host.brings = [tag, mine.facts];
		await expect(load()).rejects.toMatchObject({ code: 'conflict' });
		expect(host.ran).toEqual([]);
		await expect(loadAs({ as: AS })).resolves.toEqual({ ok: true, image: AS });
		expect(Object.fromEntries(host.images)).toEqual({ [tag]: theirs, [AS]: mine.facts });
		// a load that fails, and one the agent did not see the end of
		host.images.delete(AS);
		host.code = 1;
		await expect(loadAs({ as: AS })).rejects.toMatchObject({ code: 'exec_failed' });
		expect(Object.fromEntries(host.images)).toEqual({ [tag]: theirs });
		host.code = 0;
		host.images.set(WAITS, theirs);
		host.images.set(tag, mine.facts);
		await expect(loadAs({ as: AS })).resolves.toEqual({ ok: true, image: AS });
		expect(Object.fromEntries(host.images)).toEqual({ [tag]: theirs, [AS]: mine.facts });
	});

	// regression: after a cancel the way back ran no command: the image of before kept the name it waited
	// under, and nothing had its own
	it('gives the image of before its name back when the load is cancelled', async () => {
		saved([[tag]], [tag]);
		host.images.set(tag, theirs);
		host.brings = [tag, mine.facts];
		const gone = new AbortController();
		host.onLoad = () => gone.abort();
		await withSignal(gone.signal, () => expect(loadAs({ as: AS })).rejects.toThrow());
		expect(Object.fromEntries(host.images)).toEqual({ [tag]: theirs });
	});

	it('loads only what the backup was made of', async () => {
		saved([[tag]], [tag]);
		const { content } = await callOp('docker.image.saved', { path: file });
		host.brings = [tag, mine.facts];
		await expect(loadAs({ content })).resolves.toEqual({ ok: true, image: tag });
		await expect(loadAs({ content: 'f'.repeat(64) })).rejects.toMatchObject({
			code: 'bad_request'
		});
		// what came of it is no other thing than what the file said
		host.images.clear();
		host.brings = [tag, theirs];
		await expect(loadAs({ content })).rejects.toThrow('is not what');
		expect(host.images.size).toBe(0);
	});

	it('tries a file without leaving anything of it', async () => {
		saved([[tag]], [tag]);
		host.brings = [tag, mine.facts];
		await expect(loadAs({ trial: true })).resolves.toEqual({ ok: true, image: tag });
		const did = host.ran.map((a) => a.slice(0, 2).join(' '));
		expect(did).toEqual([
			'load --input',
			'container rm',
			'container create',
			'container rm',
			'image rm'
		]);
		expect(host.images.size).toBe(0);
		// one that was here before stays
		host.images.set(tag, mine.facts);
		await loadAs({ trial: true });
		expect([...host.images.keys()]).toEqual([tag]);
		// and another one is not touched for a trial
		host.images.set(tag, theirs);
		await expect(loadAs({ trial: true })).rejects.toMatchObject({ code: 'conflict' });
		host.images.clear();
		host.refuses = 'container create';
		await expect(loadAs({ trial: true })).rejects.toThrow('refused by the engine');
		expect(host.images.size).toBe(0);
	});

	describe('docker.image.saved', () => {
		const read = () => callOp('docker.image.saved', { path: file });
		it.each<[string, Pack]>([
			['as they are', (l) => l],
			['as a registry has them', (l) => gzipSync(l)],
			['in the newer form of a registry', (l) => zstdCompressSync(l)]
		])('says what is in a file whose layers are kept %s', async (_how, pack) => {
			saved([[tag]], [tag], [], { pack });
			const { content } = await read();
			expect(content).toMatch(/^[0-9a-f]{64}$/);
			host.brings = [tag, mine.facts];
			await expect(loadAs({ content })).resolves.toMatchObject({ image: tag });
		});

		const blobs = () => join(root, 'saved/blobs/sha256');
		const layerFile = () =>
			join(
				blobs(),
				readdirSync(blobs()).find((f) => f === sha(mine.layers[1]!))!
			);
		// regression: only the names in the list were looked at; a damaged layer passed for whole
		it.each<[string, () => void, string]>([
			['a damaged layer', () => writeFileSync(layerFile(), 'mine tw0'), 'is damaged'],
			['a missing layer', () => rmSync(layerFile()), 'layer 2 of 2 is missing']
		])('tells %s, and it is not loaded', async (_what, edit, why) => {
			saved([[tag]], [tag], [], { edit });
			await expect(read()).resolves.toEqual({
				tag,
				content: null,
				problem: expect.stringContaining(why) as string
			});
			await expect(load()).rejects.toMatchObject({ code: 'bad_request' });
			expect(host.ran).toEqual([]);
		});
	});

	// every name in the file is given to an image, over the one that has it
	it.each<[string, () => void]>([
		['a second name', () => saved([[tag, 'postgres:17']], [tag])],
		['a second image', () => saved([[tag], ['postgres:17']], [tag])],
		['another name in the index', () => saved([[tag]], [tag, 'docker.io/library/postgres:17'])],
		['no name of its own', () => saved([[]], [tag])],
		['its list twice', () => saved([[tag]], [tag], ['manifest.json'])],
		['its list under another spelling', () => saved([[tag]], [tag], ['./manifest.json'])],
		['a folder that is a link', () => linked('blobs')],
		['a list that is a link', () => linked('manifest.json')],
		[
			'a key the engine reads as another',
			() => listed(`[{"Config":"c","RepoTags":["${tag}"],"repotags":["postgres:17"]}]`)
		],
		['another file inside a folder', () => hidden('\0')],
		['data under the header of a folder', () => hidden('5')],
		['a name in an extended header', () => extended('path=manifest.json')],
		[
			'a key written twice',
			() => listed(`[{"Config":"c","RepoTags":["postgres:17"],"RepoTags":["${tag}"]}]`)
		]
	])('loads nothing from a file with %s', async (_what, make) => {
		make();
		await expect(load()).rejects.toMatchObject({ code: 'bad_request' });
		expect(host.ran).toEqual([]);
	});
});
