import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import { apiKey, user } from '#lib/server/db/schema.js';
import { isApiScope, scopeAllows } from '#lib/api.js';
import { isApiV1Path, isForeignWrite } from '#lib/server/platform/routes.js';
import {
	addressAllowed,
	authenticate,
	bearerToken,
	createApiKey,
	hashApiToken,
	parseAllow
} from './keys.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
let userId: number;

beforeEach(() => {
	db = testDb();
	const now = new Date().toISOString();
	userId = db
		.insert(user)
		.values({ username: 'admin', passwordHash: 'x', createdAt: now, updatedAt: now })
		.returning({ id: user.id })
		.get().id;
});

const make = (over: Partial<Parameters<typeof createApiKey>[0]> = {}) =>
	createApiKey(
		{
			name: 'deploy',
			scopes: ['apps:write'],
			allowIps: null,
			expiresAt: null,
			createdBy: userId,
			...over
		},
		db
	);

describe('api keys', () => {
	it('keeps only the digest of the token and finds the key by it', () => {
		const { token, row } = make();
		expect(token).toMatch(/^atc_[A-Za-z0-9_-]{43}$/);
		const stored = JSON.stringify(db.select().from(apiKey).all());
		expect(stored).not.toContain(token);
		expect(row.tokenHash).toBe(hashApiToken(token));
		expect(row.prefix).toBe(token.slice(0, 10));
		const auth = authenticate(`Bearer ${token}`, '203.0.113.5', db);
		expect(auth.ok && auth.key.id).toBe(row.id);
	});

	it('refuses missing, wrong, expired and out-of-list requests', () => {
		const { token } = make({ allowIps: ['10.0.0.0/8', '2001:db8::/32'] });
		expect(authenticate(null, '10.1.1.1', db)).toMatchObject({
			status: 401,
			error: 'missing_token'
		});
		expect(authenticate('Bearer atc_wrong', '10.1.1.1', db)).toMatchObject({
			error: 'invalid_token'
		});
		expect(authenticate(`Basic ${token}`, '10.1.1.1', db)).toMatchObject({
			error: 'invalid_token'
		});
		expect(authenticate(`Bearer ${token}`, '203.0.113.5', db)).toMatchObject({
			status: 403,
			error: 'address'
		});
		expect(authenticate(`Bearer ${token}`, '10.9.9.9', db).ok).toBe(true);
		expect(authenticate(`Bearer ${token}`, '::ffff:10.9.9.9', db).ok).toBe(true);
		expect(authenticate(`Bearer ${token}`, '2001:db8::1', db).ok).toBe(true);
		const old = make({ name: 'old', expiresAt: new Date(Date.now() - 1000).toISOString() });
		expect(authenticate(`Bearer ${old.token}`, '10.1.1.1', db)).toMatchObject({ error: 'expired' });
	});

	it('writes the last use at most once a minute, from however many addresses', () => {
		const { token, row } = make();
		const t0 = Date.parse('2026-12-19T10:00:00Z');
		authenticate(`Bearer ${token}`, '10.0.0.1', db, t0);
		authenticate(`Bearer ${token}`, '10.0.0.1', db, t0 + 30_000);
		const read = () =>
			db
				.select()
				.from(apiKey)
				.all()
				.find((k) => k.id === row.id)!;
		expect(read().lastUsedAt).toBe(new Date(t0).toISOString());
		// regression: a key used from two addresses in turn wrote with every request
		const wrote = vi.spyOn(db, 'update');
		for (let i = 0; i < 100; i++)
			authenticate(`Bearer ${token}`, `10.0.0.${1 + (i % 2)}`, db, t0 + 31_000 + i * 1000);
		expect(wrote.mock.calls.length).toBeLessThanOrEqual(2);
		authenticate(`Bearer ${token}`, '10.0.0.2', db, t0 + 300_000);
		expect(read().lastUsedIp).toBe('10.0.0.2');
	});

	it('reads addresses and ranges of both families', () => {
		expect(parseAllow('203.0.113.7')).toEqual({ ip: '203.0.113.7', bits: null });
		expect(parseAllow('10.0.0.0/8')).toEqual({ ip: '10.0.0.0', bits: 8 });
		expect(parseAllow('2001:db8::/32')).toEqual({ ip: '2001:db8::', bits: 32 });
		for (const bad of ['10.0.0.0/33', 'example.com', '1.2.3.4/8/1', '1.2.3', '::/129'])
			expect(parseAllow(bad)).toBeNull();
		expect(addressAllowed('1.2.3.4', null)).toBe(true);
		expect(addressAllowed('1.2.3.4', [])).toBe(false);
		expect(bearerToken('Bearer x')).toBeNull();
	});
});

describe('api scopes', () => {
	it('lets write read the same section only', () => {
		expect(scopeAllows(['apps:write'], 'apps:read')).toBe(true);
		expect(scopeAllows(['apps:read'], 'apps:write')).toBe(false);
		expect(scopeAllows(['apps:write'], 'sites:read')).toBe(false);
		expect(isApiScope('server:write')).toBe(false);
		expect(isApiScope('jobs:read')).toBe(true);
		expect(isApiScope('root:read')).toBe(false);
	});

	it('takes API calls past the cross-site check, which needs no cookie there', () => {
		const post = (path: string) =>
			new Request(`http://panel.test${path}`, {
				method: 'POST',
				headers: { origin: 'https://evil.test' }
			});
		expect(isApiV1Path('/api/v1/apps')).toBe(true);
		expect(isApiV1Path('/api/v10')).toBe(false);
		expect(isForeignWrite(post('/api/v1/apps/x/stop'), 'http://panel.test')).toBe(false);
		expect(isForeignWrite(post('/apps/x?/process'), 'http://panel.test')).toBe(true);
	});
});
