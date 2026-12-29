import { expect, it } from 'vitest';
import { guardMemory } from './memory-guard.ts';
import { memoryOf, type ServerMemory } from './os/memory.ts';

const MB = 1024 ** 2;
const GB = 1024 * MB;
const meminfo = (total: number, available: number, swap = 0) =>
	`MemTotal: ${total / 1024} kB\nMemAvailable: ${available / 1024} kB\nSwapTotal: ${swap / 1024} kB\nSwapFree: ${swap / 1024} kB\n`;
const none = { max: '', current: '', stat: '', swapMax: '', swapCurrent: '' };

it('takes the limit of the control group for the memory of the server, not that of its machine', () => {
	// 8 GB at its limit on a machine of 16 GB: it passed for 63 % full
	const m = memoryOf({
		meminfo: meminfo(16 * GB, 6 * GB, 16 * GB),
		max: `${8 * GB}\n`,
		current: `${8 * GB - 100 * MB}\n`,
		stat: `anon ${7 * GB}\ninactive_file ${300 * MB}\nactive_file ${200 * MB}\nslab_reclaimable 0\n`,
		swapMax: '0\n',
		swapCurrent: '0\n'
	});
	expect(m).toEqual({
		totalBytes: 8 * GB,
		availableBytes: 600 * MB,
		swapTotalBytes: 0,
		swapFreeBytes: 0,
		limited: true
	});
});

it('goes by meminfo without a limit, and with one above what the machine has', () => {
	const plain = { meminfo: meminfo(4 * GB, 2 * GB, GB) };
	const whole = {
		totalBytes: 4 * GB,
		availableBytes: 2 * GB,
		swapTotalBytes: GB,
		swapFreeBytes: GB,
		limited: false
	};
	expect(memoryOf({ ...plain, ...none })).toEqual(whole);
	expect(memoryOf({ ...plain, ...none, max: 'max\n', current: '5\n', swapMax: 'max\n' })).toEqual(
		whole
	);
	expect(memoryOf({ ...plain, ...none, max: `${8 * GB}`, current: `${GB}` })).toEqual(whole);
});

const server = (over: Partial<ServerMemory>) => () =>
	Promise.resolve({
		totalBytes: 8 * GB,
		availableBytes: 500 * MB,
		swapTotalBytes: 0,
		swapFreeBytes: 0,
		limited: true,
		...over
	});
const update = {
	source: { kind: 'url', url: 'https://x/y', sha256: 'a'.repeat(64), version: '1.4.0' }
} as never;

it('does not begin an update of the panel on a server at its limit', async () => {
	await expect(guardMemory('panel.update.start', update, server({}))).rejects.toMatchObject({
		code: 'no_memory',
		detail: { memory: { free: 500 * MB, need: 1792 * MB, total: 8 * GB } }
	});
	// swap counts; the installer makes some where it may; going back builds nothing
	await guardMemory('panel.update.start', update, server({ swapFreeBytes: 2 * GB }));
	await guardMemory('panel.update.start', update, server({ limited: false }));
	const built = { source: { ...(update as { source: object }).source, prebuilt: true } } as never;
	await guardMemory('panel.update.start', built, server({}));
	const back = { source: { kind: 'release', path: '/opt/atc-server/releases/1' } } as never;
	await guardMemory('panel.update.start', back, server({ availableBytes: 0 }));
});

it('refuses builds and new containers, never what gives memory back', async () => {
	const steps = (name: string) => ({ steps: [{ name }] }) as never;
	const low = server({ availableBytes: 100 * MB });
	await expect(guardMemory('job.runSteps', steps('build'), low)).rejects.toThrow('memory');
	await guardMemory('job.runSteps', steps('switch'), low);
	await expect(guardMemory('docker.compose', { verb: 'up' } as never, low)).rejects.toThrow();
	// regression: a Dockerfile was built however little was left
	await expect(guardMemory('docker.image.build', {} as never, low)).rejects.toThrow('memory');
	await guardMemory('docker.compose', { verb: 'stop' } as never, low);
	// a small server that is not full builds as before
	const small = server({ totalBytes: GB, availableBytes: 200 * MB });
	await guardMemory('job.runSteps', steps('build'), small);
	await guardMemory('docker.compose', { verb: 'up' } as never, small);
});

it('makes no server for a trial of a dump when memory is short, and leaves the others alone', async () => {
	const short = () =>
		Promise.resolve({
			totalBytes: 2 * GB,
			availableBytes: 300 * MB,
			swapTotalBytes: 0,
			swapFreeBytes: 0,
			limited: false
		});
	const server = { name: 'x', image: 'postgres:17', memoryBytes: 512 * MB };
	const make = (labels: Record<string, string>) =>
		guardMemory('docker.container.create', { ...server, labels } as never, short);
	await expect(make({ 'atc.database.trial': 'a' })).rejects.toMatchObject({ code: 'no_memory' });
	await expect(make({ 'atc.database': 'a' })).resolves.toBeUndefined();
});
