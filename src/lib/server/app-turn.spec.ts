import { expect, it } from 'vitest';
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
