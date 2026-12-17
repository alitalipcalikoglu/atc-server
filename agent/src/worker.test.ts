import { describe, expect, it } from 'vitest';
import { execLines } from './exec.ts';
import { mountOf } from './mounts.ts';
import { asWorker, workerCommand, WORKER_SLICE } from './worker.ts';

describe('background workers', () => {
	it('wraps a command in the worker slice at the lowest priority', () => {
		const { cmd, args } = workerCommand('restic', ['backup', '/srv']);
		expect(cmd).toBe('systemd-run');
		const line = args.join(' ');
		expect(line).toContain(`--slice=${WORKER_SLICE}`);
		expect(line).toContain('--nice=19');
		expect(line).toContain('ionice -c3 choom -n 800');
		expect(line).toContain('MemoryHigh=');
		expect(args.slice(-3)).toEqual(['restic', 'backup', '/srv']);
	});

	it('drops to the user of a build and leaves its memory to the slice', () => {
		const line = workerCommand('npm', ['ci'], { quiet: false, uid: 1001, gid: 1002 }).args.join(
			' '
		);
		expect(line).toContain('setpriv --reuid=1001 --regid=1002 --clear-groups -- npm ci');
		expect(line).not.toContain('MemoryHigh=');
	});

	it('sits beside the services, where its weight counts', () => {
		// a slice of its own at the top would compete with all services together as an equal
		expect(WORKER_SLICE).toMatch(/^system-/);
	});

	it('hands over lines as they come and stops with the signal', async () => {
		const lines: string[] = [];
		const opts = { timeoutMs: 5000, onLine: (l: string) => void lines.push(l) };
		const code = await execLines('sh', ['-c', 'echo a; echo b >&2; echo c; exit 3'], {
			...opts,
			signal: new AbortController().signal
		});
		expect(code).toBe(3);
		expect(lines.sort()).toEqual(['a', 'b', 'c']);
		const stop = new AbortController();
		const run = execLines('sleep', ['30'], { ...opts, signal: stop.signal });
		setTimeout(() => stop.abort(), 50);
		expect(await run).not.toBe(0);
	});

	it('starts the command as it is where workers are not possible', () => {
		expect(asWorker('du', ['-s'])).toEqual({ cmd: 'du', args: ['-s'] });
	});

	it('finds the disk a path is on', () => {
		const points = ['/', '/mnt/nas', '/mnt/nas/inner', '/boot'];
		expect(mountOf(points, '/mnt/nas/inner/x')).toBe('/mnt/nas/inner');
		expect(mountOf(points, '/mnt/nas')).toBe('/mnt/nas');
		expect(mountOf(points, '/mnt/nasty')).toBeNull();
		expect(mountOf(points, '/srv')).toBeNull();
	});
});
