// API keys: made in memory with the platform's random source, shown once, kept only as SHA-256.
// A lookup by that hash finds the key; the token is never logged, stored or audited.
import { youngerThan } from '#lib/shared/age.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { apiKey } from '#lib/server/db/schema.js';
import { API_TOKEN_PREFIX, isApiScope, type ApiKeyView, type ApiScope } from '#lib/api.js';

export type ApiKeyRow = typeof apiKey.$inferSelect;
export const API_KEY_MAX = 50;
/** A use is written down at most once a minute per key: no database write per request. */
const LAST_USED_EVERY_MS = 60_000;

export const hashApiToken = (token: string): string =>
	createHash('sha256').update(token).digest('hex');

/** An address or a CIDR range, IPv4 or IPv6. */
export function parseAllow(entry: string): { ip: string; bits: number | null } | null {
	const [ip, bits, extra] = entry.trim().split('/');
	if (!ip || extra !== undefined) return null;
	const family = isIP(ip);
	if (family === 0) return null;
	if (bits === undefined) return { ip, bits: null };
	if (!/^\d{1,3}$/.test(bits)) return null;
	const n = Number(bits);
	return n <= (family === 4 ? 32 : 128) ? { ip, bits: n } : null;
}

export function allowList(entries: readonly string[]): BlockList {
	const list = new BlockList();
	for (const e of entries) {
		const p = parseAllow(e);
		if (!p) continue;
		const type = isIP(p.ip) === 4 ? 'ipv4' : 'ipv6';
		if (p.bits === null) list.addAddress(p.ip, type);
		else list.addSubnet(p.ip, p.bits, type);
	}
	return list;
}

export function addressAllowed(ip: string, entries: readonly string[] | null): boolean {
	if (entries === null) return true;
	const family = isIP(ip);
	if (family === 0) return false;
	const list = allowList(entries);
	if (list.check(ip, family === 4 ? 'ipv4' : 'ipv6')) return true;
	// an IPv4 client seen as ::ffff:a.b.c.d
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
	return mapped !== undefined && list.check(mapped, 'ipv4');
}

const parseJson = <T>(text: string | null, fallback: T): T => {
	if (text === null) return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
};
export const keyScopes = (row: Pick<ApiKeyRow, 'scopes'>): ApiScope[] =>
	parseJson<unknown[]>(row.scopes, []).filter(
		(s): s is ApiScope => typeof s === 'string' && isApiScope(s)
	);
export const keyAllowIps = (row: Pick<ApiKeyRow, 'allowIps'>): string[] | null =>
	row.allowIps === null ? null : parseJson<string[]>(row.allowIps, []);

export const isExpired = (row: Pick<ApiKeyRow, 'expiresAt'>, now = Date.now()): boolean =>
	row.expiresAt !== null && Date.parse(row.expiresAt) <= now;

export const listApiKeys = (db: Db = getDb()): ApiKeyRow[] =>
	db.select().from(apiKey).orderBy(apiKey.createdAt).all();

export const getApiKey = (id: string, db: Db = getDb()): ApiKeyRow | undefined =>
	db.select().from(apiKey).where(eq(apiKey.id, id)).get();

export function apiKeyView(row: ApiKeyRow, now = Date.now()): ApiKeyView {
	return {
		id: row.id,
		name: row.name,
		prefix: row.prefix,
		scopes: keyScopes(row),
		allowIps: keyAllowIps(row),
		expiresAt: row.expiresAt,
		expired: isExpired(row, now),
		lastUsedAt: row.lastUsedAt,
		lastUsedIp: row.lastUsedIp,
		createdAt: row.createdAt
	};
}

/** Makes a key; the token comes back once and is not kept. */
export function createApiKey(
	input: {
		name: string;
		scopes: readonly ApiScope[];
		allowIps: readonly string[] | null;
		expiresAt: string | null;
		createdBy: number;
	},
	db: Db = getDb()
): { row: ApiKeyRow; token: string } {
	const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
	const row: ApiKeyRow = {
		id: randomUUID(),
		name: input.name,
		prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
		tokenHash: hashApiToken(token),
		scopes: JSON.stringify([...new Set(input.scopes)]),
		allowIps: input.allowIps === null ? null : JSON.stringify(input.allowIps),
		expiresAt: input.expiresAt,
		lastUsedAt: null,
		lastUsedIp: null,
		createdBy: input.createdBy,
		createdAt: new Date().toISOString()
	};
	db.insert(apiKey).values(row).run();
	return { row, token };
}

export const revokeApiKey = (id: string, db: Db = getDb()): void => {
	db.delete(apiKey).where(eq(apiKey.id, id)).run();
};

export type ApiAuth =
	| { ok: true; key: ApiKeyRow; scopes: ApiScope[] }
	| {
			ok: false;
			status: 401 | 403;
			error: 'missing_token' | 'invalid_token' | 'expired' | 'address';
	  };

/** The bearer token of a request, if it has the shape of one of ours. */
export function bearerToken(header: string | null): string | null {
	const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
	const token = m?.[1];
	return token && token.startsWith(API_TOKEN_PREFIX) && token.length <= 128 ? token : null;
}

export function authenticate(
	header: string | null,
	ip: string,
	db: Db = getDb(),
	now = Date.now()
): ApiAuth {
	const token = bearerToken(header);
	if (!token) return { ok: false, status: 401, error: header ? 'invalid_token' : 'missing_token' };
	const key = db
		.select()
		.from(apiKey)
		.where(eq(apiKey.tokenHash, hashApiToken(token)))
		.get();
	if (!key) return { ok: false, status: 401, error: 'invalid_token' };
	if (isExpired(key, now)) return { ok: false, status: 401, error: 'expired' };
	if (!addressAllowed(ip, keyAllowIps(key))) return { ok: false, status: 403, error: 'address' };
	// another address neither: a key used from two places at once wrote with every request
	if (key.lastUsedAt === null || !youngerThan(Date.parse(key.lastUsedAt), LAST_USED_EVERY_MS, now))
		db.update(apiKey)
			.set({ lastUsedAt: new Date(now).toISOString(), lastUsedIp: ip })
			.where(eq(apiKey.id, key.id))
			.run();
	return { ok: true, key, scopes: keyScopes(key) };
}
