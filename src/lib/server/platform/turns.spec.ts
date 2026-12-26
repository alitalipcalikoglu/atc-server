// Every guard is in the table of docs/DEVELOPMENT.md, and work that needs several takes them in its
// order (audit 2026-12-26: at least six mechanisms, and nothing said which guards what).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { besideNoBackup } from '#lib/server/backup/backup-gate.js';
import { holdMail, inMailTurn } from '#lib/server/mail/turn.js';
import { keyedTurns } from './turns.js';
import { settledNow } from './turns-testing.js';

const table = readFileSync('docs/DEVELOPMENT.md', 'utf8')
	.split('\n')
	.filter((l) => l.startsWith('| '));

it('names every guard with its file', () => {
	const made = readdirSync('src/lib/server', { recursive: true, encoding: 'utf8' })
		.filter((f) => f.endsWith('.ts') && !/\.spec\.ts$|-testing\.ts$/.test(f))
		.filter((f) =>
			/[=?] (oneAtATime|keyedTurns)\(\)/.test(readFileSync(join('src/lib/server', f), 'utf8'))
		);
	expect(made.length).toBeGreaterThan(8);
	for (const f of made)
		expect(
			table.filter((l) => l.includes(`\`${f}\``)),
			f
		).not.toEqual([]);
	// and the other way round: none that is gone
	for (const [, name, file] of table
		.join('\n')
		.matchAll(/`(\w+)`[^|`]*(?:`\w+`[^|`]*)*\(`([\w/.-]+)`\)/g))
		expect(readFileSync(join('src/lib/server', file), 'utf8'), `${name} in ${file}`).toContain(
			name
		);
});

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
