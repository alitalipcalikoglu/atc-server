// A backup that would fill its disk, on a real small disk, with the real restic and the agent's own
// server as it is here: the work is stopped while there is still room, the repository stays good,
// what is refused says why, and space can be freed again on the nearly full disk.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statfsSync,
	truncateSync,
	writeFileSync
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { floorOf, reserveOf } from '#lib/shared/disk-room.js';
import { needs } from './lib.js';

const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = process.getuid?.() === 0 && existsSync(RESTIC);
needs(ready, `disk-full.real: skipped, it needs root and ${RESTIC}`);

const MB = 1024 * 1024;
const base = mkdtempSync(join(tmpdir(), 'atc-real-test-full-'));
const disk = join(base, 'disk');
const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
let server: Server;
let sock: Socket;
let n = 0;
type Answer = { ok: boolean; result?: unknown; error?: { code: string; detail?: unknown } };
const waiting = new Map<string, (a: Answer) => void>();
const call = (op: string, params: unknown) =>
	new Promise<Answer>((done) => {
		const id = `t${++n}`;
		waiting.set(id, done);
		sock.write(JSON.stringify({ id, op, params }) + '\n');
	});
const room = () => {
	const s = statfsSync(disk);
	return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
};

beforeAll(async () => {
	if (!ready) return;
	writeFileSync(`${base}/image`, '');
	truncateSync(`${base}/image`, 1024 * MB);
	run('mkfs.ext4', ['-q', '-m', '0', `${base}/image`]);
	mkdirSync(disk);
	run('mount', ['-o', 'loop', `${base}/image`, disk]);
	mkdirSync(`${base}/data`);
	for (let i = 0; i < 6; i++) writeFileSync(`${base}/data/${i}`, randomBytes(200 * MB));
	// what runs in a process of its own starts the agent's bundle again
	run(process.execPath, ['scripts/build-agent.mjs']);
	process.argv[1] = join(process.cwd(), 'build-agent/agent.mjs');
	const { startServer } = await import('../agent/src/server.js');
	await import('../agent/src/ops/restic.js');
	await import('../agent/src/ops/fs.js');
	await import('../agent/src/ops/transfer.js');
	server = await startServer({ socketPath: `${base}/agent.sock` });
	sock = createConnection(`${base}/agent.sock`);
	let text = '';
	sock.on('data', (c) => {
		text += c.toString();
		for (let nl; (nl = text.indexOf('\n')) >= 0; text = text.slice(nl + 1)) {
			const a = JSON.parse(text.slice(0, nl)) as Answer & { id: string; event?: string };
			if (!a.event) waiting.get(a.id)?.(a);
		}
	});
}, 300_000);
afterAll(() => {
	if (!ready) return;
	sock.destroy();
	server.close();
	run('umount', ['-l', disk]);
	rmSync(base, { recursive: true, force: true });
});

it.skipIf(!ready)(
	'stops a backup before the disk is full and lets space be freed',
	async () => {
		const repo = { kind: 'local', path: `${disk}/repo`, password: 'long enough' };
		expect((await call('restic.init', { repo })).ok).toBe(true);
		const first = await call('restic.backup', { repo, paths: [`${base}/data/0`] });
		expect(first).toMatchObject({ ok: true });

		// 1.2 GB onto a disk of 1 GB
		const stopped = await call('restic.backup', { repo, paths: [`${base}/data`] });
		expect(stopped).toMatchObject({ ok: false, error: { code: 'no_space' } });
		const { total, free } = room();
		expect(free).toBeGreaterThan(0);
		expect(free).toBeLessThan(reserveOf(total));
		console.log(
			`DISK FULL: stopped with ${Math.round(free / MB)} MB left ` +
				`(floor ${Math.round(floorOf(total) / MB)} MB of ${Math.round(total / MB)} MB)`
		);

		// now nothing that fills it begins; reading, deleting and small writes do
		const again = await call('restic.backup', { repo, paths: [`${base}/data/0`] });
		expect(again).toMatchObject({ error: { code: 'no_space', detail: { disk: { free } } } });
		const upload = await call('fs.uploadBegin', { path: `${disk}/x`, size: 5 });
		expect(upload.error?.code).toBe('no_space');
		expect((await call('fs.write', { path: `${disk}/note`, content: 'x' })).ok).toBe(true);

		// what the stopped one left is let go of without room to pack anything anew
		const pruned = await call('restic.forget-snapshots', { repo, snapshots: [], prune: true });
		expect(pruned).toMatchObject({ ok: true });
		expect(room().free).toBeGreaterThan(reserveOf(total));
		expect(await call('restic.check', { repo })).toMatchObject({ ok: true });
		expect((await call('restic.backup', { repo, paths: [`${base}/data/0`] })).ok).toBe(true);
	},
	300_000
);

// review: only the begin of an upload was checked, and a move to another disk by nobody
it.skipIf(!ready)(
	'keeps two uploads and a move from another disk from filling it together',
	async () => {
		await call('fs.delete', { paths: [`${disk}/repo`], recursive: true });
		run('sync', ['-f', disk]);
		const { total, free } = room();
		const size = Math.floor((free - reserveOf(total)) * 0.7);
		const begun = await Promise.all(
			['a', 'b'].map((n) => call('fs.uploadBegin', { path: `${disk}/${n}`, size }))
		);
		expect(begun.map((r) => r.ok).sort()).toEqual([false, true]);
		expect(begun.find((r) => !r.ok)?.error?.code).toBe('no_space');
		const { uploadId } = begun.find((r) => r.ok)!.result as { uploadId: string };

		// 1.2 GB from the other disk: refused by its size, before it is anywhere near full
		const move = { from: `${base}/data`, to: `${disk}/data`, move: true };
		expect(await call('fs.transfer', move)).toMatchObject({
			ok: false,
			error: { code: expect.stringMatching(/no_space|bad_request/) as string }
		});
		// one that would fit, were the upload not promised its room
		const one = { from: `${base}/data/0`, to: `${disk}/0`, move: true };
		writeFileSync(`${disk}/ballast`, randomBytes(Math.floor(size * 0.35)));
		expect(await call('fs.transfer', one)).toMatchObject({ error: { code: 'no_space' } });
		expect(existsSync(`${base}/data/0`)).toBe(true);
		expect(existsSync(`${disk}/0`)).toBe(false);

		// somebody else fills the disk: the upload ends and leaves nothing
		writeFileSync(`${disk}/other`, randomBytes(Math.floor(room().free - floorOf(total) / 2)));
		await new Promise((r) => setTimeout(r, 300));
		const data = randomBytes(64 * 1024).toString('base64');
		expect((await call('fs.uploadChunk', { uploadId, data })).error?.code).toBe('no_space');
		expect(run('ls', ['-A', disk]).split('\n').sort()).toEqual([
			'ballast',
			'lost+found',
			'note',
			'other'
		]);

		// a move on the disk itself takes nothing: also now
		const within = { from: `${disk}/other`, to: `${disk}/other2`, move: true };
		expect((await call('fs.transfer', within)).ok).toBe(true);
		rmSync(`${disk}/other2`);
		rmSync(`${disk}/ballast`);
		run('sync', ['-f', disk]);
		expect((await call('fs.transfer', one)).ok).toBe(true);
	},
	120_000
);
