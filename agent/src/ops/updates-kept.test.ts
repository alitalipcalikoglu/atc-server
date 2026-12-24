// audit 2026-12-23: the hourly rule asked the package manager for its list although neither the
// lists of the repositories nor what is installed had changed
import { expect, it, vi } from 'vitest';
import { updatesOf } from './services.ts';

const list = [{ name: 'openssl', current: '3.0.1', candidate: '3.0.2', security: true }];

it('asks the package manager again only when its lists or the installed packages changed', async () => {
	let stamp: string | null = 'a';
	const pm = {
		updates: vi.fn(() => Promise.resolve(list)),
		stamp: () => Promise.resolve(stamp)
	};
	expect(await updatesOf(pm)).toEqual(list);
	expect(await updatesOf(pm)).toEqual(list);
	expect(pm.updates).toHaveBeenCalledTimes(1);
	stamp = 'b';
	await updatesOf(pm);
	expect(pm.updates).toHaveBeenCalledTimes(2);
	// what cannot be told is asked every time
	stamp = null;
	await updatesOf(pm);
	await updatesOf(pm);
	expect(pm.updates).toHaveBeenCalledTimes(4);
});

it('keeps nothing of a list during which something changed, and asks where no stamp is known', async () => {
	let n = 0;
	const moving = {
		updates: vi.fn(() => Promise.resolve(list)),
		stamp: () => Promise.resolve(`s${n++}`)
	};
	await updatesOf(moving);
	await updatesOf(moving);
	expect(moving.updates).toHaveBeenCalledTimes(2);
	const plain = { updates: vi.fn(() => Promise.resolve(list)) };
	await updatesOf(plain);
	await updatesOf(plain);
	expect(plain.updates).toHaveBeenCalledTimes(2);
});
