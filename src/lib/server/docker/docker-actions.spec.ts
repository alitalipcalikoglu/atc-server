import { claimDatabase } from '#lib/server/databases/holds.js';
import { gate } from '#lib/server/platform/turns-testing.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const audits: { action: string; target?: string }[] = [];
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target?: string) => audits.push({ action, target })
}));

const db = testDb();
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	getDb: () => db
}));

import {
	containerActionAction,
	createContainerAction,
	FAKE_OFF_COOKIE,
	installAction,
	pruneAction,
	pullAction,
	removeImageAction,
	removeVolumeAction,
	statusFor
} from './docker-actions.js';
import { listContainers, listImages, listVolumes } from './docker.js';
import { fakeDocker } from './docker-fake.js';
import { cleanableVolumes, pruneImpact } from './docker-view.js';
import { pruneStamp, type PruneKind } from '#lib/docker.js';
import { getJob, resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { jobsEnded } from '#lib/server/platform/jobs-testing.js';
import { testDb } from '#lib/server/db/db-testing.js';

function event(fields: Record<string, string> = {}, cookies: Record<string, string> = {}) {
	const body = new URLSearchParams(fields);
	const jar = new Map(Object.entries(cookies));
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/docker'),
		request: new Request('http://x/docker', { method: 'POST', body }),
		getClientAddress: () => '127.0.0.1',
		cookies: {
			get: (k: string) => jar.get(k),
			delete: (k: string) => jar.delete(k)
		}
	} as unknown as RequestEvent;
}

/** The stand-in's own record: what it answers with are copies. */
const container = (name: string) =>
	[...fakeDocker().containers.values()].find((c) => c.name === name)!;

describe('docker actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		audits.length = 0;
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('acts on a container and audits it', async () => {
		const r = await containerActionAction(event({ id: 'e2e-web', action: 'stop' }));
		expect(r).toMatchObject({ ok: true, kind: 'stop' });
		expect(audits.map((a) => a.action)).toContain('docker.container.stop');
		expect((await listContainers()).find((c) => c.name === 'e2e-web')?.state).toBe('exited');
	});

	// regression: only the Databases page asked whether something was at work on a database
	it('does not stop the container of a database that is being worked on', async () => {
		const box = container('atc-pg');
		box.labels['atc.database'] = 'pg';
		const release = claimDatabase('pg', 'alone');
		const stop = () => containerActionAction(event({ id: 'atc-pg', action: 'stop' }));
		expect(await stop()).toMatchObject({ ok: false, error: m.db_error_busy() });
		expect((await listContainers(true)).find((c) => c.name === 'atc-pg')?.state).toBe('running');
		release();
		expect(await stop()).toMatchObject({ ok: true });
		await containerActionAction(event({ id: 'atc-pg', action: 'start' }));
		delete box.labels['atc.database'];
	});

	it('does not touch a container while its stack is being changed', async () => {
		const box = container('e2e-web');
		box.composeProject = 'shop';
		const door = gate();
		const job = startJob('docker.stack:shop', () => door.shut);
		expect(await containerActionAction(event({ id: box.name, action: 'restart' }))).toMatchObject({
			ok: false,
			error: m.docker_stack_error_running()
		});
		door.open();
		await jobsEnded();
		expect(job.status).toBe('ok');
		box.composeProject = null;
	});

	it('refuses to delete a managed database container and unknown ids', async () => {
		const managed = await containerActionAction(event({ id: 'atc-pg', action: 'remove' }));
		expect(managed).toMatchObject({ ok: false });
		expect((managed as { error: string }).error).toContain('atc-pg');
		expect(await containerActionAction(event({ id: 'nope', action: 'remove' }))).toMatchObject({
			ok: false
		});
		expect(await containerActionAction(event({ id: 'e2e-web', action: 'explode' }))).toMatchObject({
			ok: false
		});
		expect((await listContainers()).some((c) => c.name === 'atc-pg')).toBe(true);
	});

	// regression: only Compose files were kept off the data of the panel's databases
	it('does not give a container the volume of a database of the panel', async () => {
		const r = await createContainerAction(
			event({ name: 'spy', image: 'alpine:3', volumes: 'atc-db-shop-data:/x', networks: 'atc' })
		);
		expect(r).toMatchObject({
			ok: false,
			fieldErrors: { volumes: m.docker_error_volume_panel() }
		});
	});

	it('validates the image name before pulling and pulls as a job', async () => {
		expect(await pullAction(event({ image: 'bad name;rm' }))).toMatchObject({
			ok: false,
			fieldErrors: { image: expect.any(String) as string }
		});
		const r = await pullAction(event({ image: 'alpine:3.22' }));
		expect(r).toMatchObject({ ok: true, image: 'alpine:3.22' });
		await jobsEnded();
		expect(getJob(String((r as unknown as { jobId: string }).jobId))?.status).toBe('ok');
		expect((await listImages()).some((i) => i.tags.includes('alpine:3.22'))).toBe(true);
	});

	it('removes only unused images and volumes', async () => {
		expect(await removeImageAction(event({ id: 'aaaaaaaaaaaa' }))).toMatchObject({ ok: false });
		expect(await removeImageAction(event({ id: 'cccccccccccc' }))).toMatchObject({ ok: true });
		expect(await removeVolumeAction(event({ name: 'atc-pg-data' }))).toMatchObject({ ok: false });
		expect(await removeVolumeAction(event({ name: 'e2e-unused' }))).toMatchObject({ ok: true });
		expect((await listVolumes()).some((v) => v.name === 'e2e-unused')).toBe(false);
	});

	/** As the window sends it: the choice, and the mark of what it showed for it. */
	const shown = async () => ({
		...(await pruneImpact()).impact,
		volumes: await cleanableVolumes()
	});
	const clean = async (what: PruneKind) =>
		pruneAction(event({ what, stamp: pruneStamp(what, await shown())! }));

	it('prunes with the reclaimed size and rejects unknown kinds', async () => {
		expect(await pruneAction(event({ what: 'networks' }))).toMatchObject({ ok: false });
		const r = await clean('images');
		expect(r).toMatchObject({ ok: true, deleted: 1, reclaimedBytes: 90_000_000 });
		expect(audits.map((a) => a.action)).toContain('docker.prune');
	});

	// regression: the agent could clean the build cache, but no cleanup of the panel asked
	// for it: gigabytes that only a command line gave back
	it('cleans the build cache, alone and with everything else', async () => {
		expect((await shown()).buildCache).toEqual({ count: 3, bytes: 420_000_000 });
		const r = await clean('buildCache');
		expect(r).toMatchObject({ ok: true, deleted: 3, reclaimedBytes: 420_000_000 });
		expect((await shown()).buildCache).toEqual({ count: 0, bytes: 0 });
		fakeDocker().buildCache = { count: 2, bytes: 1000 };
		const all = (await clean('all')) as { reclaimedBytes?: number };
		expect(all.reclaimedBytes).toBeGreaterThanOrEqual(1000);
		expect(fakeDocker().buildCache.count).toBe(0);
	});

	// regression: "Everything" left the images nobody uses because they had a tag
	it('takes with everything all that each single choice takes, and what it promised', async () => {
		const image = (id: string, tags: string[]) => ({
			id,
			tags,
			digests: [],
			size: 1000,
			created: new Date().toISOString(),
			dangling: tags.length === 0
		});
		const kept = image('aaaaaaaaaaa3', ['localhost/atc-build/blog:20261228-101500']);
		fakeDocker().images.push(image('aaaaaaaaaaa1', ['old/app:1']), image('aaaaaaaaaaa2', []), kept);
		const impact = await shown();
		expect(impact.allImages.count).toBeGreaterThan(impact.images.count);
		const before = fakeDocker().images.length;
		await clean('all');
		expect(before - fakeDocker().images.length).toBe(impact.allImages.count);
		// what an app of the panel goes back to
		expect(fakeDocker().images).toContainEqual(kept);
		expect(await shown()).toMatchObject({
			images: { count: 0 },
			unusedImages: { count: 0 },
			allImages: { count: 0 },
			buildCache: { count: 0 },
			containers: { count: 0 },
			volumes: { names: [] }
		});
	});

	// regression: what came to be unused after the window opened went with the rest
	it('deletes nothing when what would go is not what was shown', async () => {
		const before = await shown();
		fakeDocker().volumes.push({
			...fakeDocker().volumes[0],
			name: 'late',
			labels: {},
			inUse: false
		});
		const all = fakeDocker().volumes.length;
		for (const what of ['volumes', 'all'] as const)
			expect(await pruneAction(event({ what, stamp: pruneStamp(what, before)! }))).toMatchObject({
				ok: false,
				error: m.docker_prune_moved()
			});
		expect(fakeDocker().volumes).toHaveLength(all);
		expect(await clean('volumes')).toMatchObject({ ok: true, failed: [] });
		// a name an image got since is one the owner did not see go
		const image = fakeDocker().images.find((i) => i.id === 'aaaaaaaaaaa9') ?? {
			...fakeDocker().images[0],
			id: 'aaaaaaaaaaa9',
			tags: ['old/two:1'],
			dangling: false
		};
		fakeDocker().images.push(image);
		const { unusedImages } = (await shown()).stamps;
		image.tags = ['old/two:1', 'kept/two:1'];
		expect(await pruneAction(event({ what: 'unusedImages', stamp: unusedImages }))).toMatchObject({
			error: m.docker_prune_moved()
		});
		expect(await clean('unusedImages')).toMatchObject({ ok: true });
	});

	// regression: a volume the engine did not delete was left out of the count, and nothing said so
	it('names what could not be deleted, and why', async () => {
		fakeDocker().volumes.push({
			...fakeDocker().volumes[0],
			name: 'stuck',
			labels: {},
			inUse: false
		});
		expect(await clean('all')).toMatchObject({
			ok: true,
			failed: [{ name: 'stuck', reason: 'device or resource busy' }]
		});
		fakeDocker().volumes = fakeDocker().volumes.filter((v) => v.name !== 'stuck');
	});

	it('hides the engine for the E2E cookie and clears it on install', async () => {
		fakeDocker().installed = true;
		expect((await statusFor(event())).installed).toBe(true);
		const off = event({}, { [FAKE_OFF_COOKIE]: 'off' });
		expect((await statusFor(off)).installed).toBe(false);
		expect(installAction(off)).toMatchObject({ ok: true });
		expect((await statusFor(off)).installed).toBe(true);
	});
});
