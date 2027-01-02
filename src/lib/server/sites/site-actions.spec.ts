// What the forms of a site, the DNS provider and the VPN start besides their change.
import { beforeEach, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	applied: 0,
	refuse: false,
	later: 0,
	followed: [] as string[],
	freed: [] as string[]
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/sites/site-deploy.js', async (importActual) => ({
	...(await importActual<typeof import('./site-deploy.js')>()),
	provisionSite: () => Promise.resolve()
}));
vi.mock('#lib/server/sites/site-leftovers.js', () => ({
	freeSiteName: (id: string) => {
		state.freed.push(id);
		return Promise.resolve();
	},
	noteLeftover: () => undefined,
	clearLeftover: () => undefined
}));
vi.mock('#lib/server/caddy/load.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/caddy/load.js')>()),
	applyCaddy: () => {
		state.applied++;
		return state.refuse ? Promise.reject(new Error('caddy is away')) : Promise.resolve([]);
	},
	caddyLater: () => void state.later++,
	caddyAfterUndo: () => void state.later++
}));
vi.mock('#lib/server/sites/certs.js', async (importActual) => ({
	...(await importActual<typeof import('./certs.js')>()),
	firstCerts: (row: { id: string }) => {
		state.followed.push(row.id);
		return { id: 'job-1' };
	}
}));
vi.mock('#lib/server/vpn/apply.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/vpn/apply.js')>()),
	removeVpn: () => Promise.resolve()
}));

import { dnsAccount } from '#lib/server/db/schema.js';
import { dnsRemoveAction } from '#lib/server/dns/actions.js';
import { suggestedMailHost } from '#lib/server/mail/actions.js';
import { closeToNewWork, openToNewWork } from '#lib/server/platform/new-work.js';
import { createSiteAction, startSiteDeploy, updateSiteAction } from './site-actions.js';
import { getSite, setSiteTls, siteView } from '#lib/server/sites/sites.js';
import * as m from '#lib/paraglide/messages.js';
import { vpnRemoveAction } from '#lib/server/vpn/actions.js';
import { setupVpn } from '#lib/server/vpn/store.js';
import { testDb } from '#lib/server/db/db-testing.js';

const post = (fields: Record<string, string>) =>
	({
		params: {},
		request: new Request('https://panel.test/sites', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: { user: { username: 'admin' } },
		getClientAddress: () => '203.0.113.9'
	}) as unknown as Parameters<typeof updateSiteAction>[0];

beforeEach(() => {
	state.db = testDb();
	Object.assign(state, { applied: 0, refuse: false, later: 0, followed: [], freed: [] });
});

const form = { name: 'Shop', domains: 'shop.test', kind: 'static', tls: 'auto' };

// regression: only the switch waited for the certificate; the form sent visitors to https
// and nobody looked whether one came
it('follows the certificate when the form switches HTTPS on, and only then', async () => {
	expect(await createSiteAction(post(form))).toMatchObject({ ok: true, id: 'shop' });
	expect(
		await updateSiteAction(post({ ...form, id: 'shop', domains: 'shop.test, b.test' }))
	).toMatchObject({ ok: true });
	expect(state.followed).toEqual([]);
	setSiteTls('shop', 'none');
	expect(await updateSiteAction(post({ ...form, id: 'shop' }))).toMatchObject({
		ok: true,
		jobId: 'job-1'
	});
	expect(state.followed).toEqual(['shop']);
	expect(getSite('shop')?.tls).toBe('auto');
});

// regression: two people had the same form open; the later save took the domain of the first away
it('writes nothing over a change made while the form was open', async () => {
	expect(await createSiteAction(post(form))).toMatchObject({ ok: true });
	const seen = siteView(getSite('shop')!).revision;
	const first = { ...form, id: 'shop', seen, domains: 'shop.test, b.test' };
	expect(await updateSiteAction(post(first))).toMatchObject({ ok: true });
	const late = await updateSiteAction(post({ ...form, id: 'shop', seen, name: 'Store' }));
	expect(late).toMatchObject({ ok: false, error: m.form_changed_meanwhile() });
	expect(getSite('shop')).toMatchObject({ name: 'Shop', domains: '["shop.test","b.test"]' });
	const again = { ...first, seen: siteView(getSite('shop')!).revision, name: 'Store' };
	expect(await updateSiteAction(post(again))).toMatchObject({ ok: true });
});

// regression: the API answers 503 while the panel is updated; a deploy answered 400
it('says why a deploy was not started, for the status of the API', async () => {
	expect(await createSiteAction(post(form))).toMatchObject({ ok: true });
	closeToNewWork();
	try {
		expect(startSiteDeploy({ ...post({}), params: { id: 'shop' } }, 'git')).toMatchObject({
			kind: 'git',
			ok: false,
			reason: 'busy'
		});
	} finally {
		openToNewWork();
	}
});

// regression: a load that failed after Caddy had taken it left the new site in force
// while the list showed the one of before
it('loads what was put back when a save did not reach Caddy for sure', async () => {
	expect(await createSiteAction(post(form))).toMatchObject({ ok: true });
	state.refuse = true;
	expect(
		await updateSiteAction(post({ ...form, id: 'shop', domains: 'b.test' }))
	).not.toMatchObject({ ok: true });
	expect(getSite('shop')?.domains).toBe('["shop.test"]');
	expect(state.later).toBe(1);
});

it('loads Caddy after the DNS provider goes, and goes on trying when Caddy is away', async () => {
	for (const id of ['one', 'two'])
		state
			.db!.insert(dnsAccount)
			.values({ id, name: id, kind: 'hetzner', tokenEnc: '', checkedAt: '', createdAt: '' })
			.run();
	expect(await dnsRemoveAction(post({ id: 'one' }))).toMatchObject({ ok: true });
	expect([state.applied, state.later]).toEqual([1, 0]);
	state.refuse = true;
	expect(await dnsRemoveAction(post({ id: 'two' }))).toMatchObject({ ok: true });
	expect(await dnsRemoveAction(post({ id: 'two' }))).toMatchObject({ ok: false });
	expect([state.applied, state.later]).toEqual([2, 1]);
});

// regression: the VPN was gone and the page said the removal had failed
it('says the VPN is removed although Caddy is away, and loads Caddy later', async () => {
	setupVpn({ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: true });
	state.refuse = true;
	expect(await vpnRemoveAction(post({}))).toMatchObject({ ok: true });
	expect(state.later).toBe(1);
});

it('offers a mail name in the domain of the panel, not under an ending', () => {
	const offers = (panel: string | null, zones: string[] = []) => suggestedMailHost(panel, zones);
	expect(offers('panel.ornek.com.tr')).toBe('mail.ornek.com.tr');
	expect(offers('panel.ornek.com')).toBe('mail.ornek.com');
	expect(offers('ornek.com')).toBe('mail.ornek.com');
	expect(offers('ornek.com.tr')).toBe('mail.ornek.com.tr');
	expect(offers('a.b.ornek.com', ['ornek.com'])).toBe('mail.ornek.com');
	expect(offers(null)).toBe('');
});

// regression: a site Caddy refused left its empty folder under /srv/sites
it('removes the folder of a new site that was refused', async () => {
	state.refuse = true;
	expect(await createSiteAction(post(form))).toMatchObject({ ok: false });
	expect(getSite('shop')).toBeUndefined();
	// once before the name is taken, once after it was given back
	expect(state.freed).toEqual(['shop', 'shop']);
});
