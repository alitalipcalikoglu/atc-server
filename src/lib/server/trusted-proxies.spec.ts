import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from './db/index.js';
import { changeProxies } from './site-front-actions.js';
import {
	proxySettings,
	refreshCloudflareRanges,
	saveProxySettings,
	trustedRanges
} from './trusted-proxies.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});
const v4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '1.2.0.0/16'];
const reply = (ipv4: string[]) => () =>
	Promise.resolve(
		Response.json({
			success: true,
			result: { ipv4_cidrs: ipv4, ipv6_cidrs: ['2400:cb00::/32', '2606:4700::/32'] }
		})
	);

describe('trusted proxies', () => {
	it('Cloudflare is trusted until turned off, as 1.39.0 shipped; nothing else until asked', async () => {
		expect(trustedRanges(db)).toContain('173.245.48.0/20');
		saveProxySettings({ cloudflare: false, ranges: [] }, db);
		expect(trustedRanges(db)).toEqual([]);
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(false);
		saveProxySettings({ cloudflare: false, ranges: ['10.0.0.5'] }, db);
		expect(trustedRanges(db)).toEqual(['10.0.0.5']);
	});

	it('takes the current Cloudflare list, and keeps the one at hand on a bad answer', async () => {
		saveProxySettings({ cloudflare: true, ranges: ['10.0.0.5'] }, db);
		expect(trustedRanges(db)).toContain('104.16.0.0/13');
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(true);
		expect(trustedRanges(db)).toContain('1.2.0.0/16');
		expect(trustedRanges(db)).toContain('10.0.0.5');
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(false);
		const before = trustedRanges(db);
		// the whole internet, an empty list and a broken server change nothing
		expect(await refreshCloudflareRanges(db, reply([...v4, '0.0.0.0/0']))).toBe(false);
		expect(await refreshCloudflareRanges(db, reply([]))).toBe(false);
		expect(
			await refreshCloudflareRanges(db, () => Promise.resolve(new Response('', { status: 500 })))
		).toBe(false);
		expect(trustedRanges(db)).toEqual(before);
	});

	// review: a change of the trusted proxies started from the settings it read before its turn and
	// put the whole old settings back when Caddy refused, undoing another change made meanwhile
	it('changes in turn, and a refused change takes back only its own', async () => {
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		let refuse: (e: Error) => void = () => {};
		const refused = changeProxies(
			(now) => ({ ...now, cloudflare: false }),
			() => new Promise((_ok, no: (e: Error) => void) => (refuse = no)),
			db
		);
		const ranges = changeProxies(
			(now) => ({ ...now, ranges: ['10.0.0.5'] }),
			() => Promise.resolve(),
			db
		);
		await Promise.resolve();
		refuse(new Error('caddy says no'));
		await expect(refused).rejects.toThrow();
		await ranges;
		// the second started from what the first left (taken back), and is kept
		expect(proxySettings(db)).toEqual({ cloudflare: true, ranges: ['10.0.0.5'] });
	});
});
