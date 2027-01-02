import { describe, expect, it } from 'vitest';
import {
	conflictsWithLeftovers,
	heavy,
	inLine,
	LEFTOVER_CONFLICTS,
	Limiter,
	RESTIC_READS
} from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

// regression: heavy reads ran all at once, and kept running after the panel gave up
describe('Limiter', () => {
	// regression: the place of a finished run was given back before the waiter took
	// it; a caller that arrived in between ran too
	it('hands the place of a finished run to the next in line, never to a newcomer as well', async () => {
		const l = new Limiter(1);
		let running = 0;
		let most = 0;
		const gates: (() => void)[] = [];
		const work = () =>
			l.run(async () => {
				most = Math.max(most, ++running);
				await new Promise<void>((done) => gates.push(done));
				running--;
			});
		const first = work();
		const second = work();
		await Promise.resolve();
		expect(l.active).toBe(1);
		expect(l.queued).toBe(1);
		// the first ends; a newcomer asks at every turn after that, as soon as a place looks free
		const newcomers: Promise<void>[] = [];
		const watch = async () => {
			for (let turn = 0; turn < 12; turn++) {
				if (l.active === 0 && newcomers.length === 0) newcomers.push(work());
				await Promise.resolve();
			}
		};
		gates.shift()?.();
		const watched = watch();
		await first;
		await watched;
		// the one that waited runs, alone
		expect(running).toBe(1);
		expect(newcomers).toHaveLength(0);
		while (gates.length > 0 || running > 0) {
			gates.shift()?.();
			await new Promise((r) => setImmediate(r));
		}
		await Promise.all([second, ...newcomers]);
		expect(most).toBe(1);
		expect(l.active).toBe(0);
		expect(l.queued).toBe(0);
	});

	it('runs at most its limit, in order, and drops a cancelled waiter without running it', async () => {
		const l = new Limiter(2);
		const order: string[] = [];
		const gates: (() => void)[] = [];
		const job = (name: string) => () =>
			new Promise<string>((ok) => {
				order.push(name);
				gates.push(() => ok(name));
			});
		const ac = new AbortController();
		const a = l.run(job('a'));
		const b = l.run(job('b'));
		const c = l.run(job('c'), ac.signal);
		const d = l.run(job('d'));
		expect(l.active).toBe(2);
		expect(l.queued).toBe(2);
		ac.abort();
		await expect(c).rejects.toMatchObject({ code: 'cancelled' });
		gates[0]!();
		await a;
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['a', 'b', 'd']);
		gates[1]!();
		gates[2]!();
		expect(await Promise.all([b, d])).toEqual(['b', 'd']);
		expect(l.active).toBe(0);
	});

	it('refuses new work at once when the waiting line is full', async () => {
		const l = new Limiter(1, 1);
		let release = (): void => {};
		const first = l.run(() => new Promise<string>((r) => (release = () => r('a'))));
		const second = l.run(() => Promise.resolve('b'));
		await expect(l.run(() => Promise.resolve('c'))).rejects.toMatchObject({ code: 'busy' });
		release();
		expect(await Promise.all([first, second])).toEqual(['a', 'b']);
	});
});

// regression: four restic processes at once beside everything else on a server of 1 GB
describe('inLine', () => {
	it('reads few repositories at once and leaves places for the other heavy ops', async () => {
		const { signal } = new AbortController();
		const opens: (() => void)[] = [];
		const reads = Array.from({ length: 5 }, () =>
			inLine('restic.stats', () => new Promise<void>((r) => opens.push(r)), signal)
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(opens).toHaveLength(RESTIC_READS);
		expect(heavy.active).toBe(RESTIC_READS);
		expect(await inLine('fs.du', () => Promise.resolve('du'), signal)).toBe('du');
		for (let i = 0; i < 5; i++) {
			opens.shift()!();
			await new Promise((r) => setTimeout(r, 0));
		}
		await Promise.all(reads);
		expect(heavy.active).toBe(0);
	});
});

// regression: a rename or a small deletion went on under a worker the previous agent had left
describe('changes while old workers run', () => {
	const READS = [
		'stat',
		'realpath',
		'list',
		'read',
		'hashes',
		'download',
		'du',
		'search',
		'strayLinks',
		'sync'
	];
	it('every file operation either only reads or is held back', () => {
		const files = (Object.keys(ops) as OpName[]).filter((op) => op.startsWith('fs.'));
		const open = files.filter((op) => !LEFTOVER_CONFLICTS.has(op)).map((op) => op.slice(3));
		// a chunk goes to a file of its own, which uploadBegin made
		expect(open.sort()).toEqual([...READS, 'uploadChunk'].sort());
	});

	// regression: starting and stopping goes on, but the same operation also removes
	it('a container or an app may start and stop, not go', () => {
		const container = (action: string) =>
			conflictsWithLeftovers('docker.container.action', { id: 'web', action });
		expect(['start', 'stop', 'restart', 'kill'].some(container)).toBe(false);
		expect(container('remove')).toBe(true);
		expect(conflictsWithLeftovers('pm2.action', { name: 'a', action: 'restart' })).toBe(false);
		expect(conflictsWithLeftovers('pm2.action', { name: 'a', action: 'delete' })).toBe(true);
		expect(conflictsWithLeftovers('docker.container.rename', {})).toBe(true);
	});

	it('every Docker operation either only reads, adds, or is held back', () => {
		const docker = (Object.keys(ops) as OpName[]).filter((op) => op.startsWith('docker.'));
		const open = docker.filter((op) => !LEFTOVER_CONFLICTS.has(op)).map((op) => op.slice(7));
		expect(open.sort()).toEqual(
			[
				...['status', 'install', 'containers', 'container.inspect', 'container.action', 'stats'],
				...[
					'logs',
					'logs.follow',
					'events.follow',
					'images',
					'buildCache',
					'image.saved',
					'image.load',
					'image.pull',
					'image.build',
					'image.tags',
					'image.config',
					'dataKinds',
					'volumeData',
					'container.stopAsked',
					// a timer of systemd; the old workers run no work on a database they would cut
					'fence'
				],
				...['image.updates', 'image.search', 'volumes', 'volume.create', 'networks'],
				// resolves a file in a folder of its own: nothing of Docker's is touched
				'compose.review',
				...['network.create', 'network.ensure', 'registries.set', 'registry.check']
			].sort()
		);
	});

	// a new operation is thought about once: held back while old workers run, or named here
	it('every other operation is known to go on, or is held back', () => {
		const GOES_ON: Record<string, string> = {
			agent: 'cancel ping',
			caddy:
				'access.clear access.read authority cert.remove cert.renew certs certs.prune certs.sync config.check config.load config.part filter.install filter.remove filter.status logs.age status',
			deps: 'status',
			disk: 'parts',
			events: 'follow',
			fail2ban: 'ban config.set install set status',
			firewall: 'rule.add rule.delete set status',
			git: 'lfs.ensure',
			journal: 'follow query',
			logs: 'clear configure trimApps trimDocker usage',
			mail: 'bans boxes cert.sync queue queue.act reports reports.read sent test unban',
			net: 'listener',
			packages: 'updates upgrade upgrading',
			panel: 'config.set releases restart update.start update.status',
			php: 'list',
			pm2: 'action describe env flush follow list logs renew save',
			process: 'kill',
			quota: 'enable set status usage',
			rclone: 'install',
			remote: 'check hostKeys install pair unpair',
			remotedisk: 'apply reconnect status',
			restic: 'install open snapshot snapshot-list stats status',
			rewind: 'binlogEnd pieces',
			runtime: 'list resolve',
			service: 'action get list',
			ssh: 'config config.set keys.add keys.list keys.remove',
			system:
				'disks info patchRuns poweroff processes reboot selfUsage setAutoUpdates setDns setHostname setLocale setMemoryGuard setNtp setPatchTime setSwap setSwappiness setTimezone settings stats unitRestarts',
			tasks: 'crontabDisable crontabs output runs start stop sync',
			terminal: 'attach close input list open resize',
			undo: 'ack keep now',
			users: 'create groups list setPassword setSudo',
			vpn: 'apply install peers remove status',
			walls: 'apply status'
		};
		const known = Object.entries(GOES_ON).flatMap(([area, names]) =>
			names.split(' ').map((n) => `${area}.${n}`)
		);
		const open = (Object.keys(ops) as OpName[]).filter(
			(op) => !LEFTOVER_CONFLICTS.has(op) && !/^(fs|docker)\./.test(op)
		);
		expect(open.sort()).toEqual(known.sort());
	});
});
