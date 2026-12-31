import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDiskLimit, diskLimitProblem } from '#lib/server/apps/disk-limit.js';
import { envProblems } from '#lib/server/apps/app-form.js';
import type { QuotaStatus } from '#lib/server/host/disk-quota.js';
import type { Db } from '#lib/server/db/index.js';
import * as m from '#lib/paraglide/messages.js';

const state = vi.hoisted(() => ({ db: null as unknown as Db }));
vi.mock('#lib/server/db/index.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/host/tasks.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/host/tasks.js')>()),
	syncAppTasks: () => Promise.resolve()
}));

import { testDb } from '#lib/server/db/db-testing.js';
import { appRevisions } from '#lib/server/apps/action-outcome.js';
import { envAction } from '#lib/server/apps/app-actions.js';
import { appEnv, createApp, getApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';

// regression: two administrators had the same form open; the later save undid the first in silence
describe('a form that was changed by somebody else while it was open', () => {
	const save = (fields: Record<string, string>) =>
		envAction({
			params: { id: 'shop' },
			request: new Request('https://panel.test/apps/shop', {
				method: 'POST',
				body: new URLSearchParams(fields)
			}),
			locals: { user: { username: 'admin' } },
			getClientAddress: () => '203.0.113.9'
		} as unknown as Parameters<typeof envAction>[0]);
	const revision = () => appRevisions(getApp('shop')!).env;

	beforeEach(() => {
		state.db = testDb();
		createApp(
			appInput.parse({ name: 'Shop', source: { kind: 'archive' }, script: 'index.js' }),
			state.db
		);
	});

	it('is not saved, and says so', async () => {
		const seen = revision();
		expect(await save({ env: 'A=1', seen })).toMatchObject({ ok: true });
		expect(await save({ env: 'B=1', seen })).toMatchObject({
			ok: false,
			error: m.form_changed_meanwhile()
		});
		expect(appEnv(getApp('shop')!)).toEqual({ A: '1' });
		expect(await save({ env: 'A=1\nB=1', seen: revision() })).toMatchObject({ ok: true });
		expect(appEnv(getApp('shop')!)).toEqual({ A: '1', B: '1' });
	});
});

describe('envProblems', () => {
	it('accepts plain KEY=value lines, comments and blanks', () => {
		expect(envProblems('A=1\n# note\n\nB="two words"\n')).toEqual({ reserved: [], badLines: [] });
	});

	it('names every reserved key once', () => {
		const r = envProblems('PORT=80\nNODE_ENV=dev\nPORT=81\nOK=1');
		expect(r.reserved).toEqual(['PORT', 'NODE_ENV']);
	});

	it('reports the line numbers of lines that are no KEY=value', () => {
		expect(envProblems('A=1\njust text\n=x\n1BAD=2\nB=2').badLines).toEqual([2, 3, 4]);
	});
});

describe('diskLimitProblem', () => {
	const status =
		(state: QuotaStatus['state'], reason?: QuotaStatus['reason'], fstype = 'ext4') =>
		() =>
			Promise.resolve({ mount: '/', fstype, tools: true, state, reason });
	it('lets an unchanged or removed limit through without asking the server', async () => {
		const never = () => Promise.reject(new Error('not asked'));
		expect(await diskLimitProblem(1024, 1024, never)).toBeNull();
		expect(await diskLimitProblem(null, 1024, never)).toBeNull();
	});
	it('needs quota on to set a limit, and says why it cannot be', async () => {
		expect(await diskLimitProblem(1024, null, status('on'))).toBeNull();
		expect(await diskLimitProblem(1024, null, status('off'))).toContain('Disk sınırlarını aç…');
		expect(await diskLimitProblem(1024, null, status('unsupported', 'container'))).toContain(
			'kapsayıcı'
		);
		expect(await diskLimitProblem(1024, null, status('unsupported', 'xfs'))).toContain('XFS');
		expect(await diskLimitProblem(1024, null, status('unsupported', 'fstype', 'btrfs'))).toContain(
			'btrfs'
		);
		// the agent does not answer: neither on nor off, and said with its reason (before:
		// it read "limits are not on" while they were)
		const unread = await diskLimitProblem(1024, null, () => Promise.reject(new Error('down')));
		expect(unread).toContain('okunamadı');
		expect(unread).toContain('down');
		expect(unread).not.toContain('Disk sınırlarını aç…');
	});
});

// regression: a limit emptied while the quota state could not be read was saved as "no
// limit" and never taken off the account: the kernel went on holding the old one
describe('applyDiskLimit', () => {
	const calls: [string, number | null][] = [];
	const set = ((user: string, mb: number | null) => {
		calls.push([user, mb]);
		return Promise.resolve({ ok: true as const });
	}) as Parameters<typeof applyDiskLimit>[3] extends infer D
		? D extends { set: infer S }
			? S
			: never
		: never;
	const state = (s: 'on' | 'off') => () =>
		Promise.resolve({ state: s } as Awaited<
			ReturnType<typeof import('#lib/server/host/disk-quota.js').quotaStatus>
		>);

	it('takes the limit off when quota is on, and needs nothing when it is off', async () => {
		calls.length = 0;
		await applyDiskLimit('app-a', null, 1024, { status: state('on'), set });
		await applyDiskLimit('app-a', null, 1024, { status: state('off'), set });
		expect(calls).toEqual([['app-a', null]]);
	});

	it('fails when the state cannot be read, and changes nothing', async () => {
		calls.length = 0;
		await expect(
			applyDiskLimit('app-a', null, 1024, {
				status: () => Promise.reject(new Error('timeout')),
				set
			})
		).rejects.toThrow(/okunamadı.*timeout/);
		expect(calls).toEqual([]);
	});
});
