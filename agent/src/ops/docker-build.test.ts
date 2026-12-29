// The build of an image from the files of somebody else: what root's client is told to read, and
// where the commands of the Dockerfile run.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	kit: true,
	holds: '',
	code: 0,
	ran: [] as string[][],
	says: [] as string[]
}));
vi.mock('../exec.ts', async (actual) => ({
	...(await actual<typeof import('../exec.ts')>()),
	exec: (_bin: string, args: string[]) =>
		(args[0] === 'image' ? host.holds : host.kit)
			? Promise.resolve({ stdout: args[0] === 'image' ? host.holds : 'v0.39', stderr: '' })
			: Promise.reject(new Error("unknown command 'buildx'"))
}));
vi.mock('./stream.ts', async (actual) => ({
	...(await actual<typeof import('./stream.ts')>()),
	stream: (_bin: string, args: string[], ctx: { emit: (e: string, d: unknown) => void }) => {
		host.ran.push(args);
		for (const line of host.says) ctx.emit('log', { line });
		return Promise.resolve(host.code);
	}
}));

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
	Object.assign(host, { kit: true, holds: ARCH, code: 0, ran: [], says: [] });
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
	/** A file of `docker save`, with these names in its list and in its index. */
	const saved = (tags: string[][], names: (string | undefined)[] = [], extra: string[] = []) => {
		const at = join(root, 'saved');
		rmSync(at, { recursive: true, force: true });
		mkdirSync(at);
		writeFileSync(
			join(at, 'manifest.json'),
			JSON.stringify(tags.map((RepoTags) => ({ Config: 'c', RepoTags, Layers: [] })))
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
		execFileSync('tar', ['-cf', file, '-C', at, 'manifest.json', 'index.json', ...extra]);
	};
	/** The same file with a link in it, or with another list. */
	const again = (...names: string[]) =>
		execFileSync('tar', ['-cf', file, '-C', join(root, 'saved'), ...names]);
	const linked = (name: string) => {
		saved([[tag]], [tag]);
		rmSync(join(root, 'saved', name), { force: true });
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
		await expect(load()).resolves.toEqual({ ok: true });
		expect(host.ran).toEqual([['load', '--input', file]]);
		host.holds = '';
		await expect(load()).rejects.toMatchObject({ code: 'not_found' });
		// a server with another processor: it is built there again
		host.holds = 's390x';
		await expect(load()).rejects.toThrow('s390x');
		host.code = 1;
		await expect(load()).rejects.toMatchObject({ code: 'exec_failed' });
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
