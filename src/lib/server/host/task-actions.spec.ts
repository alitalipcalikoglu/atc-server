// regression: a change the agent refused put back the row it had read before it waited for its turn,
// over what another administrator had saved meanwhile
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

const state = vi.hoisted(() => ({
	db: null as Db | null,
	/** What the agent does with the next calls of `tasks.sync`; none left: it takes the tasks. */
	answers: [] as (() => Promise<unknown>)[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string) => {
			if (op !== 'tasks.sync') return Promise.resolve({ users: [{ name: 'deneme' }] });
			const next = state.answers.shift();
			return next ? next() : Promise.resolve({ problems: [] });
		}
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import { taskActions } from '#lib/server/host/task-actions.js';
import { createTask, getTask } from '#lib/server/host/tasks.js';
import * as m from '#lib/paraglide/messages.js';

const FIELDS = {
	command: 'echo selam',
	appId: '',
	user: 'deneme',
	cwd: '/home/deneme',
	schedule: '0 3 * * *',
	timeoutMin: '60',
	persistent: 'off',
	notify: 'fail'
};
const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/server?tab=tasks'),
		request: new Request('http://x/server', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;
const save = (id: string, name: string) => taskActions.taskSave(event({ ...FIELDS, id, name }));

let id = '';
beforeEach(() => {
	state.db = testDb();
	state.answers = [];
	id = createTask({ ...FIELDS, name: 'ilk', timeoutMin: 60 } as never).id;
});

describe('two administrators change one task', () => {
	it('keeps what the first saved when the change of the second is refused', async () => {
		let letGo = () => {};
		const held = new Promise<void>((done) => (letGo = done));
		state.answers = [
			() => held.then(() => ({ problems: [] })),
			() => Promise.reject(new Error('systemd: no'))
		];
		const first = save(id, 'birinci');
		const second = save(id, 'ikinci');
		await vi.waitFor(() => expect(getTask(id)?.name).toBe('birinci'));
		letGo();
		expect(await first).toMatchObject({ ok: true });
		expect(await second).toMatchObject({ ok: false });
		expect(getTask(id)?.name).toBe('birinci');
	});

	it('says so when the task was deleted while the change waited for its turn', async () => {
		let letGo = () => {};
		const held = new Promise<void>((done) => (letGo = done));
		state.answers = [() => held.then(() => ({ problems: [] }))];
		const first = save(id, 'birinci');
		await vi.waitFor(() => expect(getTask(id)?.name).toBe('birinci'));
		const gone = taskActions.taskDelete(event({ id }));
		const late = save(id, 'geç kalan');
		letGo();
		expect(await first).toMatchObject({ ok: true });
		expect(await gone).toMatchObject({ ok: true });
		expect(await late).toMatchObject({ ok: false, error: m.tasks_error_gone() });
		expect(getTask(id)).toBeUndefined();
	});
});
