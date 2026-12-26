import { expect, it, vi } from 'vitest';
import { appAction, appProcess, fakeSetProcess } from './app-runtime.js';
import { appBusy, appTurn, inAppTurn } from './app-turn.js';

const soon = () => new Promise((r) => setTimeout(r, 5));

it('gives the processes of an app to one at a time, in the order they came', async () => {
	const seen: string[] = [];
	const deploy = appTurn('shop');
	await deploy.take();
	const restart = inAppTurn('shop', () => Promise.reject(new Error('no answer')));
	const look = inAppTurn('shop', () => Promise.resolve(seen.push('look')));
	const other = inAppTurn('blog', () => Promise.resolve(seen.push('other')));
	restart.catch(() => seen.push('restart'));
	await other;
	await soon();
	expect(seen).toEqual(['other']);
	expect(appBusy('shop')).toBe(true);
	deploy.free();
	await look;
	await soon();
	expect([...seen].sort()).toEqual(['look', 'other', 'restart']);
	expect(appBusy('shop')).toBe(false);
	// a deploy that ended before its turn frees nothing of others
	appTurn('shop').free();
	await inAppTurn('shop', () => Promise.resolve());
});

it('lets a turn do more of its own work, and nothing it left behind', async () => {
	const seen: string[] = [];
	let late: Promise<unknown> = Promise.resolve();
	await inAppTurn('shop', async () => {
		await inAppTurn('blog', () => inAppTurn('shop', () => Promise.resolve(seen.push('nested'))));
		const deploy = appTurn('shop');
		await deploy.take();
		deploy.free();
		expect(appBusy('shop')).toBe(true);
		late = soon().then(() => inAppTurn('shop', () => Promise.resolve(seen.push('late'))));
	});
	const other = appTurn('shop');
	await other.take();
	await soon();
	await soon();
	expect(seen).toEqual(['nested']);
	other.free();
	await late;
	expect(seen).toEqual(['nested', 'late']);
});

// regression: a stop between the steps of a deploy was undone by the start that followed it
it('makes a stop wait for the deploy at its last steps', async () => {
	vi.stubEnv('ATC_E2E_FAKE_STATS', '1');
	fakeSetProcess('app-shop', 'online');
	const deploy = appTurn('shop');
	await deploy.take();
	const stop = appAction({ id: 'shop' }, 'stop');
	await soon();
	expect((await appProcess({ id: 'shop' }))?.status).toBe('online');
	deploy.free();
	await stop;
	expect((await appProcess({ id: 'shop' }))?.status).toBe('stopped');
	fakeSetProcess('app-shop', null);
	vi.unstubAllEnvs();
});
