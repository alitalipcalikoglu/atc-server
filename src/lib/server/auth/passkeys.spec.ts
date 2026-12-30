// Passkeys against an authenticator made here: it signs with a real key and writes its answers byte
// by byte as a browser and a device do (WebAuthn, "none" attestation).
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Cookies } from '@sveltejs/kit';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { passkey, user } from '#lib/server/db/schema.js';
import {
	addPasskey,
	askForPasskey,
	beginPasskey,
	checkPasskey,
	listPasskeys,
	PASSKEY_COOKIE,
	passkeyHost,
	passkeyPlace,
	passkeysAt,
	removePasskey
} from './passkeys.js';

const HOST = 'panel.example.test';
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest();

function jar(): Cookies {
	const kept = new Map<string, string>();
	return {
		get: (n: string) => kept.get(n),
		set: (n: string, v: string) => void kept.set(n, v),
		delete: (n: string) => void kept.delete(n)
	} as unknown as Cookies;
}

/** The few CBOR forms an answer needs. */
const head = (major: number, n: number): Buffer =>
	n < 24
		? Buffer.from([(major << 5) | n])
		: n < 256
			? Buffer.from([(major << 5) | 24, n])
			: Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
const int = (n: number) => (n < 0 ? head(1, -1 - n) : head(0, n));
const bytes = (b: Uint8Array) => Buffer.concat([head(2, b.length), b]);
const text = (s: string) => Buffer.concat([head(3, s.length), Buffer.from(s)]);
const map = (...pairs: [Buffer, Buffer][]) =>
	Buffer.concat([head(5, pairs.length), ...pairs.flat()]);

class Device {
	readonly id = randomBytes(16);
	readonly #key: KeyObject;
	readonly #cose: Buffer;
	counter = 0;
	/** The lock was opened (a finger, a face, a code), not only a button pressed. */
	verified = true;
	constructor() {
		const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		this.#key = pair.privateKey;
		const { x, y } = pair.publicKey.export({ format: 'jwk' });
		this.#cose = map(
			[int(1), int(2)],
			[int(3), int(-7)],
			[int(-1), int(1)],
			[int(-2), bytes(Buffer.from(x!, 'base64url'))],
			[int(-3), bytes(Buffer.from(y!, 'base64url'))]
		);
	}
	#data(rpId: string, more = Buffer.alloc(0)): Buffer {
		const count = Buffer.alloc(4);
		count.writeUInt32BE(this.counter);
		const flags = 1 | (this.verified ? 4 : 0) | (more.length ? 64 : 0);
		return Buffer.concat([sha(rpId), Buffer.from([flags]), count, more]);
	}
	#client = (type: string, challenge: string, origin: string) =>
		Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
	#answer = (response: object) => ({
		id: b64(this.id),
		rawId: b64(this.id),
		type: 'public-key' as const,
		clientExtensionResults: {},
		response
	});
	make(challenge: string, origin = `https://${HOST}`, rpId = HOST): string {
		const length = Buffer.from([0, this.id.length]);
		const about = Buffer.concat([Buffer.alloc(16), length, this.id, this.#cose]);
		return JSON.stringify(
			this.#answer({
				clientDataJSON: b64(this.#client('webauthn.create', challenge, origin)),
				attestationObject: b64(
					map(
						[text('fmt'), text('none')],
						[text('attStmt'), map()],
						[text('authData'), bytes(this.#data(rpId, about))]
					)
				),
				transports: ['internal', 'odd']
			})
		);
	}
	enter(challenge: string, origin = `https://${HOST}`, rpId = HOST) {
		const client = this.#client('webauthn.get', challenge, origin);
		const data = this.#data(rpId);
		const signature = sign('sha256', Buffer.concat([data, sha(client)]), this.#key);
		return this.#answer({
			clientDataJSON: b64(client),
			authenticatorData: b64(data),
			signature: b64(signature)
		}) as Parameters<typeof checkPasskey>[1];
	}
}

let db: Db;
let cookies: Cookies;
const ME = { id: 1, username: 'admin' };
beforeEach(() => {
	db = testDb();
	cookies = jar();
	const now = new Date().toISOString();
	for (const username of ['admin', 'other'])
		db.insert(user).values({ username, passwordHash: 'x', createdAt: now, updatedAt: now }).run();
});

const begin = async (who = ME) =>
	(await beginPasskey(who, { cookies, rpId: HOST, rpName: 'Panel' }, db)).challenge;
const add = (credential: string, id = ME.id) =>
	addPasskey(id, { credential, name: 'Mac' }, { cookies, rpId: HOST }, db);
const ask = async () => (await askForPasskey(cookies, HOST)).challenge;
const withKey = async () => {
	const device = new Device();
	expect(await add(device.make(await begin()))).toEqual({ ok: true });
	return device;
};

describe('where a passkey can be', () => {
	const at = (host: string) => ({ headers: new Headers({ host }) });
	it('is a host name, never an IP address', () => {
		expect(passkeyHost(at('panel.example.test:8443'))).toBe(HOST);
		for (const host of ['203.0.113.7:3900', '[2001:db8::1]:3900', '', 'a b'])
			expect(passkeyHost(at(host)), host).toBeNull();
	});
	it('needs HTTPS, except on the computer itself', () => {
		expect(passkeyPlace(at('localhost:3900'), new URL('http://localhost:3900'))).toBe('localhost');
		expect(passkeyPlace(at(HOST), new URL(`https://${HOST}`))).toBe(HOST);
	});
});

describe('adding a passkey', () => {
	it('stores the public half, once', async () => {
		const device = await withKey();
		expect(listPasskeys(1, db)).toMatchObject([
			{ id: b64(device.id), name: 'Mac', rpId: HOST, lastUsedAt: null }
		]);
		expect(passkeysAt(HOST, db)).toBe(true);
		expect(passkeysAt('elsewhere.test', db)).toBe(false);
		expect(await add(device.make(await begin()))).toEqual({ ok: false, why: 'known' });
	});

	it('takes no answer to another question, of another account or used before', async () => {
		const device = new Device();
		const refused = { ok: false, why: 'refused' };
		await begin();
		expect(await add(device.make(b64(randomBytes(32))))).toEqual(refused);
		expect(await add(device.make(await begin()), 2)).toEqual(refused);
		const challenge = await begin();
		const cookie = cookies.get(PASSKEY_COOKIE)!;
		expect(await add(device.make(challenge))).toEqual({ ok: true });
		cookies.set(PASSKEY_COOKIE, cookie, { path: '/' });
		expect(await add(new Device().make(challenge))).toEqual(refused);
		expect(await add('no json')).toEqual(refused);
	});

	it('takes none made at another address or without the lock of the device', async () => {
		const device = new Device();
		for (const [origin, rpId] of [
			['https://evil.test', HOST],
			[`http://${HOST}`, HOST],
			[`https://${HOST}`, 'evil.test']
		])
			expect(await add(device.make(await begin(), origin, rpId))).toMatchObject({ ok: false });
		device.verified = false;
		expect(await add(device.make(await begin()))).toMatchObject({ ok: false });
	});
});

describe('signing in with a passkey', () => {
	it('finds the account, whatever port the address has, and notes the use', async () => {
		const device = await withKey();
		const found = await checkPasskey(
			cookies,
			device.enter(await ask(), `https://${HOST}:8443`),
			db
		);
		expect(found?.row.username).toBe('admin');
		expect(listPasskeys(1, db)[0].lastUsedAt).not.toBeNull();
	});

	it('refuses an answer that is sent again', async () => {
		const device = await withKey();
		const challenge = await ask();
		const cookie = cookies.get(PASSKEY_COOKIE)!;
		const answer = device.enter(challenge);
		expect(await checkPasskey(cookies, answer, db)).not.toBeNull();
		cookies.set(PASSKEY_COOKIE, cookie, { path: '/' });
		expect(await checkPasskey(cookies, answer, db)).toBeNull();
	});

	it('refuses another key, another address, a missing lock and a counter that went back', async () => {
		const device = await withKey();
		const stranger = new Device();
		const forged = { ...stranger.enter(await ask()), id: b64(device.id), rawId: b64(device.id) };
		expect(await checkPasskey(cookies, forged, db)).toBeNull();
		expect(await checkPasskey(cookies, stranger.enter(await ask()), db)).toBeNull();
		expect(
			await checkPasskey(cookies, device.enter(await ask(), 'https://evil.test'), db)
		).toBeNull();
		device.verified = false;
		expect(await checkPasskey(cookies, device.enter(await ask()), db)).toBeNull();
		device.verified = true;
		device.counter = 5;
		expect(await checkPasskey(cookies, device.enter(await ask()), db)).not.toBeNull();
		device.counter = 4;
		expect(await checkPasskey(cookies, device.enter(await ask()), db)).toBeNull();
	});

	it('refuses an answer of another kind, name or question, whatever is right about it', async () => {
		const device = await withKey();
		// signed for another name, at the right address
		expect(
			await checkPasskey(cookies, device.enter(await ask(), `https://${HOST}`, 'evil.test'), db)
		).toBeNull();
		// a page inside another site, and names that only look like this one
		for (const origin of [
			`https://${HOST}.evil.test`,
			`https://evil.test/${HOST}`,
			`http://${HOST}`,
			`https://sub.${HOST}`,
			'null',
			''
		])
			expect(await checkPasskey(cookies, device.enter(await ask(), origin), db), origin).toBeNull();
		// the question for a new passkey does not open the panel, and neither does none
		expect(await checkPasskey(cookies, device.enter(await begin()), db)).toBeNull();
		expect(await checkPasskey(jar(), device.enter(await ask()), db)).toBeNull();
		// what was asked to be made is no answer to signing in
		const made = JSON.parse(device.make(await ask())) as { response: { clientDataJSON: string } };
		const entered = device.enter(await ask());
		entered.response.clientDataJSON = made.response.clientDataJSON;
		expect(await checkPasskey(cookies, entered, db)).toBeNull();
	});

	it('opens the panel once for answers that come at the same moment', async () => {
		const device = await withKey();
		const answer = device.enter(await ask());
		const cookie = cookies.get(PASSKEY_COOKIE)!;
		const at = () => {
			const own = jar();
			own.set(PASSKEY_COOKIE, cookie, { path: '/' });
			return checkPasskey(own, answer, db);
		};
		const all = await Promise.all([at(), at(), at(), at()]);
		expect(all.filter(Boolean)).toHaveLength(1);
	});

	it('ends with the passkey and with the account', async () => {
		const device = await withKey();
		expect(removePasskey(2, b64(device.id), db)).toBeNull();
		expect(removePasskey(1, b64(device.id), db)).toBe('Mac');
		expect(await checkPasskey(cookies, device.enter(await ask()), db)).toBeNull();
		await withKey();
		db.delete(user).run();
		expect(db.select().from(passkey).all()).toEqual([]);
	});
});
