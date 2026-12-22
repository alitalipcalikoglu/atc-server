import { describe, expect, it, vi } from 'vitest';
import {
	burnVerify,
	checkPasswordPolicy,
	hashPassword,
	needsRehash,
	verifyHash
} from './password.js';

describe('password policy', () => {
	it('enforces length bounds', () => {
		expect(checkPasswordPolicy('short-one', 'admin')).toBe('too_short');
		expect(checkPasswordPolicy('x'.repeat(129), 'admin')).toBe('too_long');
		expect(checkPasswordPolicy('x1'.repeat(6), 'admin')).toBeNull();
	});

	it('rejects the username inside the password, case-insensitively', () => {
		expect(checkPasswordPolicy('MyAdmin-Pass-9876', 'admin')).toBe('contains_username');
	});

	it('rejects common passwords and repeated characters', () => {
		expect(checkPasswordPolicy('password1234', 'bob')).toBe('common');
		expect(checkPasswordPolicy('123456789012', 'bob')).toBe('common');
		expect(checkPasswordPolicy('aaaaaaaaaaaaaa', 'bob')).toBe('common');
		expect(checkPasswordPolicy('correct-horse-battery', 'bob')).toBeNull();
	});
});

describe('password hashing', () => {
	it('hashes with argon2id at the configured cost and verifies', async () => {
		const hash = await hashPassword('correct-horse-battery');
		expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
		expect(await verifyHash(hash, 'correct-horse-battery')).toBe(true);
		expect(await verifyHash(hash, 'wrong')).toBe(false);
		expect(needsRehash(hash)).toBe(false);
	});

	it('flags weaker hashes for rehash and tolerates garbage hashes', async () => {
		expect(needsRehash('$argon2id$v=19$m=4096,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA')).toBe(
			true
		);
		expect(await verifyHash('not-a-hash', 'x')).toBe(false);
		await expect(burnVerify('anything')).resolves.toBeUndefined();
	});
});

// regression (user report): every login ran its own 64 MiB argon2 hash with no cap, so a burst of
// sign-ins from many addresses could take the server's memory
describe('hash slots', () => {
	it('runs at most HASH_SLOTS at once and refuses past the line, without counting a wrong password', async () => {
		const { withHashSlot, hashLoad, HASH_SLOTS, HASH_QUEUE, HashBusyError } =
			await import('./password.js');
		let peak = 0;
		let now = 0;
		const gates: (() => void)[] = [];
		const job = () =>
			withHashSlot(
				() =>
					new Promise<void>((done) => {
						now++;
						peak = Math.max(peak, now);
						gates.push(() => {
							now--;
							done();
						});
					}),
				{ waitMs: 5000 }
			);
		const jobs = Array.from({ length: HASH_SLOTS + HASH_QUEUE }, job);
		await new Promise((r) => setTimeout(r, 0));
		expect(hashLoad()).toEqual({ running: HASH_SLOTS, waiting: HASH_QUEUE });
		await expect(job()).rejects.toBeInstanceOf(HashBusyError);
		while (gates.length || hashLoad().running) {
			gates.shift()?.();
			await new Promise((r) => setTimeout(r, 0));
		}
		await Promise.all(jobs);
		expect(peak).toBe(HASH_SLOTS);
		expect(hashLoad()).toEqual({ running: 0, waiting: 0 });
	});

	it('gives up on a wait that takes too long and frees its place', async () => {
		const { withHashSlot, hashLoad, HASH_SLOTS, HashBusyError } = await import('./password.js');
		const opens: (() => void)[] = [];
		const held = Array.from({ length: HASH_SLOTS }, () =>
			withHashSlot(() => new Promise<void>((d) => opens.push(d)))
		);
		await expect(withHashSlot(() => Promise.resolve(1), { waitMs: 20 })).rejects.toBeInstanceOf(
			HashBusyError
		);
		expect(hashLoad().waiting).toBe(0);
		opens.forEach((o) => o());
		await Promise.all(held);
		expect(await withHashSlot(() => Promise.resolve(7))).toBe(7);
		expect(hashLoad()).toEqual({ running: 0, waiting: 0 });
	});

	it('still tells a wrong password from a right one', async () => {
		const { hashPassword, verifyHash } = await import('./password.js');
		const h = await hashPassword('correct horse battery');
		expect(await verifyHash(h, 'correct horse battery')).toBe(true);
		expect(await verifyHash(h, 'wrong')).toBe(false);
		expect(await verifyHash('not-a-hash', 'x')).toBe(false);
	});

	// review (whole-project analysis): a flood from many addresses kept the line full, and the
	// administrator's own sign-in was answered "busy" with the rest
	it('lets a sign-in from a known address in when the line is full, ahead of the others', async () => {
		const { withHashSlot, HASH_SLOTS, HASH_QUEUE, HashBusyError } = await import('./password.js');
		const opens: (() => void)[] = [];
		const order: string[] = [];
		const job = (name: string, first = false) =>
			withHashSlot(
				() =>
					new Promise<void>((done) => {
						order.push(name);
						opens.push(done);
					}),
				{ first }
			);
		const flood = Array.from({ length: HASH_SLOTS + HASH_QUEUE }, (_, i) => job(`flood${i}`));
		await expect(job('late')).rejects.toBeInstanceOf(HashBusyError);
		const admin = job('admin', true);
		await new Promise((r) => setTimeout(r, 5));
		// one slot frees: the administrator is next, not the first of the flood in line
		opens.shift()!();
		await new Promise((r) => setTimeout(r, 5));
		expect(order[HASH_SLOTS]).toBe('admin');
		while (opens.length) {
			opens.shift()!();
			await new Promise((r) => setTimeout(r, 1));
		}
		await Promise.all([...flood, admin]);
	});

	// review: the known address was let in without any limit, so a burst from it filled the memory
	it('ends the line of the known addresses too, each line on its own', async () => {
		const { withHashSlot, hashLoad, HASH_SLOTS, HASH_QUEUE, HASH_FIRST_QUEUE, HashBusyError } =
			await import('./password.js');
		const opens: (() => void)[] = [];
		const job = (first: boolean) =>
			withHashSlot(() => new Promise<void>((done) => opens.push(done)), { first });
		const jobs = Array.from({ length: HASH_SLOTS + HASH_FIRST_QUEUE }, () => job(true));
		await expect(job(true)).rejects.toBeInstanceOf(HashBusyError);
		jobs.push(...Array.from({ length: HASH_QUEUE }, () => job(false)));
		await expect(job(false)).rejects.toBeInstanceOf(HashBusyError);
		expect(hashLoad().waiting).toBe(HASH_QUEUE + HASH_FIRST_QUEUE);
		while (hashLoad().running) {
			opens.shift()?.();
			await new Promise((r) => setTimeout(r, 0));
		}
		await Promise.all(jobs);
	});

	// review: the refusal of the first unknown name was kept and answered every later one
	it('makes the throwaway hash again after a full line refused it', async () => {
		vi.resetModules();
		const fresh = await import('./password.js');
		const opens: (() => void)[] = [];
		const full = Array.from({ length: fresh.HASH_SLOTS + fresh.HASH_QUEUE }, () =>
			fresh.withHashSlot(() => new Promise<void>((done) => opens.push(done)))
		);
		await expect(fresh.burnVerify('x')).rejects.toBeInstanceOf(fresh.HashBusyError);
		while (fresh.hashLoad().running) {
			opens.shift()?.();
			await new Promise((r) => setTimeout(r, 0));
		}
		await Promise.all(full);
		await expect(fresh.burnVerify('x')).resolves.toBeUndefined();
	});
});
