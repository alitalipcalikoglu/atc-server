// Where the page of an app is, and the sites that follow it to another place.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { getSite } from '#lib/server/sites/site-rows.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { type InstallRow } from '#lib/server/store/store.js';
import { announceMove, moveSites, plannedMove, shapeOf, webNow } from './web-target.js';

const state = vi.hoisted(() => ({ applied: 0, resolved: 0 }));
const told = vi.hoisted((): unknown[] => []);
vi.mock('#lib/server/caddy/load.js', async (original) => ({
	...(await original<object>()),
	applyCaddy: () => (state.applied++, Promise.resolve([]))
}));
vi.mock('#lib/server/sites/container-sites.js', async (original) => ({
	...(await original<object>()),
	pageMoves: (sites: string[], to: unknown) => (told.push([sites, to]), Promise.resolve()),
	checkContainer: () => Promise.resolve(),
	resolveContainerSites: () => (state.resolved++, Promise.resolve())
}));

let db: Db;
beforeEach(() => {
	db = testDb();
	Object.assign(state, { applied: 0, resolved: 0 });
});
const web = (service: string, port: number) => ({
	web: { service, port, domain: 'optional' as const },
	compose: `services:\n  ${service}:\n    image: x\n    ports:\n      - "${port}"\n`
});
const site = (name: string, container: string, port: number) =>
	createSite(
		siteInput.parse({
			...{ name, domains: `${name}.example.com`, kind: 'container' },
			...{ container, containerPort: port }
		}),
		db
	);
const row = (over: Partial<InstallRow>): InstallRow =>
	({ stack: 'shop', siteId: null, shape: null, ...over }) as InstallRow;

describe('the page of an app that moves', () => {
	it('plans the move of the sites that led to the old place', () => {
		const a = site('a', 'shop/web', 80);
		const b = site('b', 'shop/web', 80);
		site('admin', 'shop/web', 81);
		site('other', 'blog/web', 80);
		const plan = plannedMove(row({ shape: shapeOf(web('web', 80)) }), '', web('app', 3000), db);
		expect(plan).toEqual({
			from: { service: 'web', port: 80 },
			to: { service: 'app', port: 3000 },
			sites: expect.arrayContaining([a.id, b.id]) as string[]
		});
		expect(plan?.sites).toHaveLength(2);
		expect(plannedMove(row({ shape: shapeOf(web('web', 80)) }), '', web('web', 80), db)).toBeNull();
	});

	it('of an older install moves only what the new file has no more', () => {
		const own = site('a', 'shop/web', 8080);
		const old = row({ siteId: own.id });
		// somebody pointed it at a port of their own: the service is still there
		expect(plannedMove(old, '', web('web', 80), db)).toBeNull();
		expect(plannedMove(old, web('web', 8080).compose, web('web', 80), db)?.sites).toEqual([own.id]);
		expect(plannedMove(old, '', web('app', 80), db)?.sites).toEqual([own.id]);
		expect(webNow(old, web('web', 80), db)).toMatchObject({ service: 'web', port: 8080 });
	});

	// a change of the site while the update runs is its owner's word
	it('leaves a site alone that was pointed elsewhere meanwhile, there and back', async () => {
		const a = site('a', 'shop/web', 80);
		const b = site('b', 'shop/web', 80);
		const move = {
			from: { service: 'web', port: 80 },
			to: { service: 'app', port: 3000 },
			sites: [a.id, b.id, 'gone']
		};
		const now = (id: string) => {
			const s = getSite(id, db)!;
			return `${s.container}:${s.containerPort}`;
		};
		await moveSites('shop', move, false, db);
		expect([now(a.id), now(b.id)]).toEqual(['shop/app:3000', 'shop/app:3000']);
		db.$client.prepare('update site set container_port = 9000 where id = ?').run(b.id);
		// regression: on the way back its visitors were led to the page of the old version
		await announceMove('shop', { ...move, from: move.to, to: move.from }, false, db);
		expect(told).toEqual([[[a.id], { ref: 'shop/web', port: 80 }]]);
		await moveSites('shop', move, true, db);
		expect([now(a.id), now(b.id)]).toEqual(['shop/web:80', 'shop/app:9000']);
		expect(state).toEqual({ applied: 2, resolved: 2 });
	});
});
