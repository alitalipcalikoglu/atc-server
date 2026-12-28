// The build of an image from the files of somebody else: what root's client is told to read, and
// where the commands of the Dockerfile run.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ kit: true, code: 0, ran: [] as string[][] }));
vi.mock('../exec.ts', async (actual) => ({
	...(await actual<typeof import('../exec.ts')>()),
	exec: () =>
		host.kit
			? Promise.resolve({ stdout: 'v0.39', stderr: '' })
			: Promise.reject(new Error("unknown command 'buildx'"))
}));
vi.mock('./stream.ts', async (actual) => ({
	...(await actual<typeof import('./stream.ts')>()),
	stream: (_bin: string, args: string[]) => {
		host.ran.push(args);
		return Promise.resolve(host.code);
	}
}));

const { callOp } = await import('./op-call.ts');
await import('./docker-build.ts');

const root = mkdtempSync(join(tmpdir(), 'atc-build-'));
const context = join(root, 'repo');
const tag = 'localhost/atc-build/blog:20261228-101500';
const build = (dockerfile = 'Dockerfile') =>
	callOp('docker.image.build', { context, dockerfile, tag, pull: true });

beforeEach(() => {
	rmSync(context, { recursive: true, force: true });
	mkdirSync(join(context, 'docker'), { recursive: true });
	writeFileSync(join(context, 'Dockerfile'), 'FROM scratch\n');
	Object.assign(host, { kit: true, code: 0, ran: [] });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('docker.image.build', () => {
	it('builds the folder under the limits of background work, marked as ours', async () => {
		await expect(build()).resolves.toEqual({ ok: true, image: tag });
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
