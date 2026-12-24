// A Docker volume with driver options on a real Docker: its folder is empty while no container
// runs, and the agent mounts it for the time a backup reads it. Root only; everything it makes is
// removed at the end.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { checkoutAgent, docker } from './lib.js';

const ready = process.getuid?.() === 0;
if (!ready) console.warn('volume-hold.real: skipped, it needs root');

const NAME = 'atc-real-hold';

describe.skipIf(!ready)('a volume Docker mounts from elsewhere', () => {
	let agent: AgentLike;
	let outside: string;
	const hold = (release = false) =>
		agent.call('docker.volume.hold', { name: NAME, ...(release ? { release } : {}) });
	const volume = async () =>
		(await agent.call('docker.volumes', {})).volumes.find((v) => v.name === NAME)!;

	beforeAll(async () => {
		agent = await checkoutAgent();
		outside = mkdtempSync(join(tmpdir(), 'atc-real-hold-'));
		writeFileSync(join(outside, 'photo.txt'), 'kept');
		docker(
			...['volume', 'create', '--driver', 'local', '--opt', 'type=none'],
			...['--opt', 'o=bind', '--opt', `device=${outside}`, NAME]
		);
	});
	afterAll(async () => {
		await hold(true).catch(() => undefined);
		docker('volume', 'rm', '-f', NAME);
		rmSync(outside, { recursive: true, force: true });
	});

	// audit 2026-12-23: the empty folder went into the backup, and the backup counted as whole
	it('is empty while nothing runs, has its files while it is held, and is let go again', async () => {
		const v = await volume();
		expect(v.options).toEqual({ type: 'none', o: 'bind', device: outside });
		expect(readdirSync(v.mountpoint)).toEqual([]);

		expect(await hold()).toEqual({ held: true });
		expect(readdirSync(v.mountpoint)).toEqual(['photo.txt']);
		// held once: a second backup part does not mount it again
		expect(await hold()).toEqual({ held: false });

		expect(await hold(true)).toEqual({ held: false });
		expect(readdirSync(v.mountpoint)).toEqual([]);
		// nothing of ours left to take off
		await hold(true);
		expect(readdirSync(outside)).toEqual(['photo.txt']);
	});

	it('mounts nothing for an ordinary volume', async () => {
		docker('volume', 'create', `${NAME}-plain`);
		try {
			expect(await agent.call('docker.volume.hold', { name: `${NAME}-plain` })).toEqual({
				held: false
			});
		} finally {
			docker('volume', 'rm', '-f', `${NAME}-plain`);
		}
	});
});
