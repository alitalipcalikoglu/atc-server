// Work that needs several guards takes them in the order of the table in docs/DEVELOPMENT.md; that
// every guard is in it is the lint rule `guard-table`.
import { expect, it, vi } from 'vitest';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { besideNoBackup } from '#lib/server/backup/backup-gate.js';
import { holdMail, inMailTurn } from '#lib/server/mail/turn.js';
import { keyedTurns } from './turns.js';
import { settledNow } from './turns-testing.js';

it('ends when everything needs the same guards in the order of the table', async () => {
	const never = new AbortController().signal;
	const done: string[] = [];
	const restore = (n: number) =>
		besideNoBackup(vi.fn(), never, () =>
			holdMail(() =>
				inAppTurn('shop', async () => {
					await settledNow();
					done.push(`restore ${n}`);
				})
			)
		);
	const edit = () => inMailTurn(() => Promise.resolve(done.push('edit')));
	const restart = () => inAppTurn('shop', () => settledNow().then(() => done.push('restart')));
	const backup = () =>
		besideNoBackup(vi.fn(), never, () =>
			inAppTurn('shop', () => Promise.resolve(done.push('backup')))
		);
	await Promise.all([restore(1), backup(), restart(), restore(2), restart()]);
	await edit();
	expect([...done].sort()).toEqual([
		'backup',
		'edit',
		'restart',
		'restart',
		'restore 1',
		'restore 2'
	]);
});

it('is why the order counts: the other way round two wait for each other', async () => {
	const [a, b] = [keyedTurns(), keyedTurns()];
	const ended = vi.fn();
	void a
		.inTurn('x', () => settledNow().then(() => b.inTurn('x', () => Promise.resolve())))
		.then(ended);
	void b
		.inTurn('x', () => settledNow().then(() => a.inTurn('x', () => Promise.resolve())))
		.then(ended);
	await settledNow();
	await settledNow();
	await settledNow();
	expect(ended).not.toHaveBeenCalled();
});
