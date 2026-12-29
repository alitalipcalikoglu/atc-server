// Passkeys (WebAuthn): signing in with the lock of the device instead of a password. The device asks
// for a finger, a face or its code each time, so a passkey stands for the password and the second
// step together. A passkey belongs to the host name it was made at (`rpId`) and is offered nowhere
// else, which is what makes it safe from a copied sign-in page.
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Cookies } from '@sveltejs/kit';
import { PASSKEYS_MAX } from '#lib/passkeys.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { passkey } from '#lib/server/db/schema.js';
import { signPayload, verifyPayload } from '#lib/server/security/signed-cookie.js';
import { dropCookie, setCookie } from './cookies.js';
import { getUserById, type UserRow } from './users.js';

const TTL_MS = 5 * 60_000;
export const PASSKEY_COOKIE = 'atc_passkey';

/** The library is large and few requests need it. */
const webauthn = () => import('@simplewebauthn/server');

type Asked = Pick<Request, 'headers'>;
/** The host name the browser came to; null where there can be no passkey: at an IP address. */
export function passkeyHost(request: Asked): string | null {
	const host = request.headers.get('host') ?? '';
	const name = URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : '';
	return !name || name.startsWith('[') || isIP(name) ? null : name;
}
/** Browsers know passkeys only on a page that came over HTTPS (or from the computer itself). */
export function passkeyPlace(request: Asked, url: URL): string | null {
	const host = passkeyHost(request);
	const safe = config.SESSION_SECURE || url.protocol === 'https:' || host === 'localhost';
	return safe ? host : null;
}

// --- the question that is answered once

type Purpose = 'passkey-add' | 'passkey-login';
/** Questions of a panel that was stopped are worth nothing: what was used up is only known here. */
const RUN = randomUUID();
/** Questions that were answered, until they are over anyway. */
const used = new Map<string, number>();

function ask(cookies: Cookies, purpose: Purpose, challenge: string, uid = 0): void {
	const value = signPayload(purpose, { c: challenge, uid, run: RUN }, TTL_MS);
	setCookie(cookies, PASSKEY_COOKIE, value, TTL_MS / 1000);
}
function asked(cookies: Cookies, purpose: Purpose, uid = 0): string | null {
	const said = verifyPayload<{ c: string; uid: number; run: string }>(
		purpose,
		cookies.get(PASSKEY_COOKIE)
	);
	dropCookie(cookies, PASSKEY_COOKIE);
	return said?.run === RUN && said.uid === uid && !used.has(said.c) ? said.c : null;
}
/** False when the question was answered in the meantime. */
function useUp(challenge: string, now = Date.now()): boolean {
	for (const [c, until] of used) if (until < now) used.delete(c);
	if (used.has(challenge)) return false;
	used.set(challenge, now + TTL_MS);
	return true;
}

// --- what the browser sends

const b64 = (max: number) =>
	z
		.string()
		.max(max)
		.regex(/^[\w-]+$/);
const common = {
	id: b64(1400),
	rawId: b64(1400),
	type: z.literal('public-key'),
	clientExtensionResults: z.object({}).default({})
};
const TRANSPORTS = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'] as const;
/** (fields a browser adds of its own are left out, not refused) */
const newKey = z.object({
	...common,
	response: z.object({
		clientDataJSON: b64(4096),
		attestationObject: b64(12_000),
		transports: z.array(z.string().max(32)).max(10).optional()
	})
});
export const passkeyAnswer = z.object({
	...common,
	response: z.object({
		clientDataJSON: b64(4096),
		authenticatorData: b64(4096),
		signature: b64(8192),
		userHandle: z
			.string()
			.max(200)
			.nullish()
			.transform((v) => v ?? undefined)
	})
});

/**
 * The address the browser says it was at, when that is one of `rpId`: the name of the passkey, over
 * HTTPS. Its port does not matter, and neither does what a proxy made of the address on the way.
 */
function originAt(rpId: string, clientDataJSON: string): string | null {
	try {
		const { origin } = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as {
			origin?: unknown;
		};
		const at = new URL(typeof origin === 'string' ? origin : '');
		const safe = at.protocol === 'https:' || at.hostname === 'localhost';
		return safe && at.hostname === rpId ? at.origin : null;
	} catch {
		return null;
	}
}

// --- an account's passkeys

const transportsOf = (row: { transports: string }) =>
	row.transports.split(' ').filter((t) => (TRANSPORTS as readonly string[]).includes(t)) as never[];

export function listPasskeys(userId: number, db: DbOrTx = getDb()) {
	return db
		.select({
			id: passkey.id,
			name: passkey.name,
			rpId: passkey.rpId,
			createdAt: passkey.createdAt,
			lastUsedAt: passkey.lastUsedAt
		})
		.from(passkey)
		.where(eq(passkey.userId, userId))
		.orderBy(passkey.createdAt)
		.all();
}
export const passkeysAt = (rpId: string | null, db: Db = getDb()): boolean =>
	rpId !== null &&
	db.select({ id: passkey.id }).from(passkey).where(eq(passkey.rpId, rpId)).limit(1).all().length >
		0;

/** What the browser needs to make a passkey. */
export async function beginPasskey(
	row: Pick<UserRow, 'id' | 'username'>,
	{ cookies, rpId, rpName }: { cookies: Cookies; rpId: string; rpName: string },
	db: Db = getDb()
) {
	const { generateRegistrationOptions } = await webauthn();
	const known = db.select().from(passkey).where(eq(passkey.userId, row.id)).all();
	const options = await generateRegistrationOptions({
		rpName,
		rpID: rpId,
		userName: row.username,
		userID: new Uint8Array(Buffer.from(`atc-${row.id}`)),
		attestationType: 'none',
		excludeCredentials: known
			.filter((k) => k.rpId === rpId)
			.map((k) => ({ id: k.id, transports: transportsOf(k) })),
		authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
	});
	ask(cookies, 'passkey-add', options.challenge, row.id);
	return options;
}

export type PasskeyAdded = { ok: true } | { ok: false; why: 'refused' | 'known' | 'many' };
export async function addPasskey(
	userId: number,
	given: { credential: string; name: string },
	{ cookies, rpId }: { cookies: Cookies; rpId: string },
	db: Db = getDb()
): Promise<PasskeyAdded> {
	const challenge = asked(cookies, 'passkey-add', userId);
	const answer = newKey.safeParse(parsed(given.credential));
	if (!challenge || !answer.success) return { ok: false, why: 'refused' };
	const origin = originAt(rpId, answer.data.response.clientDataJSON);
	if (!origin) return { ok: false, why: 'refused' };
	const { verifyRegistrationResponse } = await webauthn();
	const made = await verifyRegistrationResponse({
		response: answer.data,
		expectedChallenge: challenge,
		expectedOrigin: origin,
		expectedRPID: rpId,
		requireUserVerification: true
	}).catch(() => null);
	if (!made?.verified || !useUp(challenge)) return { ok: false, why: 'refused' };
	const { credential } = made.registrationInfo;
	return db.transaction((tx): PasskeyAdded => {
		if (listPasskeys(userId, tx).length >= PASSKEYS_MAX) return { ok: false, why: 'many' };
		const written = tx
			.insert(passkey)
			.values({
				id: credential.id,
				userId,
				name: given.name,
				rpId,
				publicKey: Buffer.from(credential.publicKey).toString('base64url'),
				counter: credential.counter,
				transports: (answer.data.response.transports ?? []).join(' ').slice(0, 200),
				createdAt: new Date().toISOString()
			})
			.onConflictDoNothing()
			.run();
		return written.changes > 0 ? { ok: true } : { ok: false, why: 'known' };
	});
}

/** The name of the passkey that went; null when the account has none with that id. */
export function removePasskey(userId: number, id: string, db: Db = getDb()): string | null {
	const gone = db
		.delete(passkey)
		.where(and(eq(passkey.id, id), eq(passkey.userId, userId)))
		.returning({ name: passkey.name })
		.all();
	return gone[0]?.name ?? null;
}

// --- signing in

/** What the browser needs to answer with any passkey it has for this address. */
export async function askForPasskey(cookies: Cookies, rpId: string) {
	const { generateAuthenticationOptions } = await webauthn();
	const options = await generateAuthenticationOptions({ rpID: rpId, userVerification: 'required' });
	ask(cookies, 'passkey-login', options.challenge);
	return options;
}

/** The account a passkey belongs to, or null when the answer is not one of a passkey known here. */
export async function checkPasskey(
	cookies: Cookies,
	answer: z.infer<typeof passkeyAnswer>,
	db: Db = getDb()
): Promise<{ row: UserRow; name: string } | null> {
	const challenge = asked(cookies, 'passkey-login');
	const key = db.select().from(passkey).where(eq(passkey.id, answer.id)).get();
	const row = key && getUserById(key.userId, db);
	if (!challenge || !row) return null;
	const origin = originAt(key.rpId, answer.response.clientDataJSON);
	if (!origin) return null;
	const { verifyAuthenticationResponse } = await webauthn();
	const said = await verifyAuthenticationResponse({
		response: answer,
		expectedChallenge: challenge,
		expectedOrigin: origin,
		expectedRPID: key.rpId,
		requireUserVerification: true,
		credential: {
			id: key.id,
			publicKey: new Uint8Array(Buffer.from(key.publicKey, 'base64url')),
			counter: key.counter
		}
	}).catch(() => null);
	if (!said?.verified || !useUp(challenge)) return null;
	// a passkey that was taken away while it was looked at does not open the panel
	const still = db
		.update(passkey)
		.set({
			counter: sql`max(${passkey.counter}, ${said.authenticationInfo.newCounter})`,
			lastUsedAt: new Date().toISOString()
		})
		.where(eq(passkey.id, key.id))
		.run();
	return still.changes > 0 ? { row, name: key.name } : null;
}

function parsed(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}
