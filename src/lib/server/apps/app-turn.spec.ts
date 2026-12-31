import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ops } from '#lib/shared/agent/ops.js';
import { appAction, appProcesses } from './app-runtime.js';
import { appBusy, appTurnLater, changeProcess, inAppTurn, PM2_OPS } from './app-turn.js';
import { startFakeApp } from '#lib/server/agent/stand-ins-testing.js';
import { gate, holdTurn, settledNow } from '#lib/server/platform/turns-testing.js';

const processOf = async (id: string) => (await appProcesses([id])).get(id);

vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));

it('gives the processes of an app to one at a time, in the order they came', async () => {
	const seen: string[] = [];
	const deploy = await holdTurn(appTurnLater, 'shop');
	const restart = inAppTurn('shop', () => Promise.reject(new Error('no answer')));
	const look = inAppTurn('shop', () => Promise.resolve(seen.push('look')));
	const other = inAppTurn('blog', () => Promise.resolve(seen.push('other')));
	restart.catch(() => seen.push('restart'));
	await other;
	await settledNow();
	expect(seen).toEqual(['other']);
	expect(appBusy('shop')).toBe(true);
	await deploy.free();
	await look;
	await settledNow();
	expect([...seen].sort()).toEqual(['look', 'other', 'restart']);
	expect(appBusy('shop')).toBe(false);
	// a deploy that ended before its turn frees nothing of others
	const brief = await holdTurn(appTurnLater, 'shop');
	await appTurnLater('shop', () => Promise.resolve());
	expect(appBusy('shop')).toBe(true);
	await brief.free();
	// one that gave up while it waited lets nobody in before those ahead of it
	const ahead = await holdTurn(appTurnLater, 'shop');
	await appTurnLater('shop', (take) => Promise.race([take(), Promise.resolve()]));
	const after = vi.fn(() => Promise.resolve());
	const last = inAppTurn('shop', after);
	await settledNow();
	expect(after).not.toHaveBeenCalled();
	await ahead.free();
	await last;
	expect(after).toHaveBeenCalledOnce();
});

it('lets a turn do more of its own work, and nothing it left behind', async () => {
	const seen: string[] = [];
	const left = gate();
	let late: Promise<unknown> = Promise.resolve();
	await inAppTurn('shop', async () => {
		await inAppTurn('blog', () => inAppTurn('shop', () => Promise.resolve(seen.push('nested'))));
		await appTurnLater('shop', (take) => take());
		expect(appBusy('shop')).toBe(true);
		late = left.shut.then(() => inAppTurn('shop', () => Promise.resolve(seen.push('late'))));
	});
	const other = await holdTurn(appTurnLater, 'shop');
	left.open();
	await settledNow();
	expect(seen).toEqual(['nested']);
	await other.free();
	await late;
	expect(seen).toEqual(['nested', 'late']);
});

// regression: a stop between the steps of a deploy was undone by the start that followed it
it('makes a stop wait for the deploy at its last steps', async () => {
	await startFakeApp('app-shop');
	const deploy = await holdTurn(appTurnLater, 'shop');
	const stop = appAction({ id: 'shop' }, 'stop');
	await settledNow();
	expect((await processOf('shop'))?.status).toBe('online');
	await deploy.free();
	await stop;
	expect((await processOf('shop'))?.status).toBe('stopped');
});

// regression: four releases in a row found one more place that changed the processes of an app
// without its turn, and nothing failed
it('refuses to change a process outside the turn of its app', async () => {
	const call = vi.fn(() => Promise.resolve({ ok: true }));
	const change = (name: string) =>
		changeProcess({ call } as never, 'pm2.action', { name, action: 'stop' });
	await expect(change('app-shop')).rejects.toThrow('not in the turn');
	// somebody else having it is not enough, nor a deploy that has not come to its turn
	const other = await holdTurn(appTurnLater, 'shop');
	await expect(change('app-shop:worker')).rejects.toThrow('not in the turn');
	await expect(appTurnLater('shop', () => change('app-shop'))).rejects.toThrow('not in the turn');
	await other.free();
	expect(call).not.toHaveBeenCalled();
	await inAppTurn('shop', () => change('app-shop:worker'));
	await appTurnLater('shop', (take) => take().then(() => change('app-shop')));
	// a process of nobody's app has no turn
	await change('pm2-logrotate');
	expect(call).toHaveBeenCalledTimes(3);
});

it('knows every operation on processes, and those that need a turn go through one door', () => {
	expect(Object.keys(PM2_OPS).sort()).toEqual(
		Object.keys(ops)
			.filter((o) => o.startsWith('pm2.'))
			.sort()
	);
	const guarded = Object.entries(PM2_OPS).flatMap(([op, kind]) => (kind === 'turn' ? [op] : []));
	const direct = readdirSync('src', { recursive: true, encoding: 'utf8' })
		.filter((f) => /\.(ts|svelte)$/.test(f) && !/\.(spec|test)\.ts$|-testing\.ts$/.test(f))
		.flatMap((f) => {
			const text = readFileSync(join('src', f), 'utf8');
			return guarded
				.filter((op) => new RegExp(`\\bcall\\(\\s*'${op.replace('.', '\\.')}'`).test(text))
				.map((op) => `${f}: ${op}`);
		});
	expect(direct).toEqual([]);
});
