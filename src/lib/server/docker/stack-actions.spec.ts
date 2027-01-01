// regression: no test loaded this module. What each action refuses, what it takes back when
// its job cannot start, and what it writes to the audit log are tried here; the compose work
// itself is `stacks.ts`, which has its own tests.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

type State = {
	audits: { action: string; target: string }[];
	calls: string[];
	/** What the next call of that name throws. */
	fail: Map<string, unknown>;
	storeBusy: boolean | { kind: string; id: string };
	/** Another job takes the stack while its new file is judged. */
	beginsMeanwhile?: boolean;
	install: null | { id: string };
	built: boolean;
};
const state = vi.hoisted((): State => ({
	audits: [],
	calls: [],
	fail: new Map(),
	storeBusy: false,
	install: null,
	built: false
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target: string) => state.audits.push({ action, target })
}));
vi.mock('#lib/server/platform/heavy-jobs.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/platform/heavy-jobs.js')>()),
	needHeavyPlace: () => {
		if (state.fail.has('place')) throw state.fail.get('place');
	}
}));
vi.mock('./stack-turn.js', async (actual) => ({
	...(await actual<typeof import('./stack-turn.js')>()),
	stackWork: () => state.storeBusy
}));
vi.mock('#lib/server/store/store.js', () => ({
	getInstall: () => state.install,
	removeInstall: (_i: unknown, volumes: boolean) => {
		state.calls.push(`removeInstall volumes=${volumes}`);
		return { id: 'job-store' };
	}
}));
vi.mock('#lib/server/docker/stacks.js', async (actual) => {
	const real = await actual<typeof import('./stacks.js')>();
	const step = <T>(name: string, value: T): T => {
		state.calls.push(name);
		const what = name.split(' ')[0] ?? name;
		if (state.fail.has(what)) throw state.fail.get(what);
		return value;
	};
	return {
		...real,
		isBuilt: () => state.built,
		createStack: (name: string) => Promise.resolve(step(`createStack ${name}`, { name })),
		updateStack: (
			row: { name: string },
			_y: string,
			_e: unknown,
			_v: unknown,
			free: () => void
		) => {
			if (state.beginsMeanwhile) state.storeBusy = { kind: 'docker.stack:shop', id: 'j9' };
			free();
			return Promise.resolve(step(`updateStack ${row.name}`, row));
		},
		dropStack: (row: { name: string }) => Promise.resolve(step(`dropStack ${row.name}`, undefined)),
		getStack: (name: string) => step(`getStack ${name}`, { name }),
		stackJob: (row: { name: string }, verb: string, o?: { removeVolumes?: boolean }) =>
			step(`stackJob ${row.name} ${verb}${o?.removeVolumes ? ' volumes' : ''}`, { id: 'job-1' }),
		deleteStack: (row: { name: string }, volumes: boolean, o: { forget: boolean }) =>
			step(`deleteStack ${row.name} volumes=${volumes} forget=${o.forget}`, { id: 'job-2' })
	};
});

import {
	createStackAction,
	deleteStackAction,
	stackVerbAction,
	updateStackAction
} from './stack-actions.js';
import { StackError } from './stacks.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';

const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		request: new Request('http://x/docker', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;
const compose = 'services:\n  web:\n    image: nginx:1\n  db:\n    image: postgres:17\n';

beforeEach(() => {
	state.beginsMeanwhile = false;
	state.audits = [];
	state.calls = [];
	state.fail = new Map();
	state.storeBusy = false;
	state.install = null;
});

describe('making a stack', () => {
	it('writes the file, starts it as a job and writes who did', async () => {
		expect(await createStackAction(event({ name: 'shop', compose }))).toEqual({
			kind: 'stack.create',
			ok: true,
			jobId: 'job-1',
			services: 2,
			name: 'shop'
		});
		expect(state.calls).toEqual(['createStack shop', 'stackJob shop up']);
		expect(state.audits).toEqual([{ action: 'docker.stack.create', target: 'shop' }]);
	});

	it('names the field that is wrong, and writes nothing', async () => {
		expect(await createStackAction(event({ name: 'shop', compose: '' }))).toMatchObject({
			ok: false,
			fieldErrors: { compose: m.docker_stack_error_compose_empty() }
		});
		expect(await createStackAction(event({ name: 'Shop One', compose }))).toMatchObject({
			ok: false,
			fieldErrors: { name: m.docker_stack_error_name() }
		});
		expect(await createStackAction(event({ name: 'shop', compose, user: 'root' }))).toMatchObject({
			ok: false
		});
		expect(state.calls).toEqual([]);
	});

	it('says which of the three it was: a name that is taken, a file compose refuses, anything else', async () => {
		state.fail.set('createStack', new StackError('exists', 'shop exists'));
		expect(await createStackAction(event({ name: 'shop', compose }))).toMatchObject({
			fieldErrors: { name: m.docker_stack_error_exists() }
		});
		state.fail.set('createStack', new StackError('invalid', 'services.web.image is required'));
		expect(await createStackAction(event({ name: 'shop', compose }))).toMatchObject({
			fieldErrors: {
				compose: m.docker_stack_error_compose({ detail: 'services.web.image is required' })
			}
		});
		state.fail.set('createStack', new Error('disk is full'));
		expect(await createStackAction(event({ name: 'shop', compose }))).toMatchObject({
			ok: false,
			error: 'disk is full'
		});
		expect(state.audits).toEqual([]);
	});

	it('takes the stack back when its job cannot start', async () => {
		state.fail.set('stackJob', new JobConflictError('stack:shop', 'job-0'));
		expect(await createStackAction(event({ name: 'shop', compose }))).toMatchObject({
			ok: false,
			error: m.docker_stack_error_running()
		});
		expect(state.calls).toEqual(['createStack shop', 'stackJob shop up', 'dropStack shop']);
		expect(state.audits).toEqual([]);
	});
});

describe('changing, running and removing a stack', () => {
	it('keeps its hands off a stack the store is working on', async () => {
		state.storeBusy = true;
		const busy = { ok: false, error: m.docker_stack_error_running() };
		expect(await updateStackAction(event({ name: 'shop', compose }))).toMatchObject(busy);
		expect(await stackVerbAction(event({ name: 'shop', verb: 'restart' }))).toMatchObject(busy);
		expect(await deleteStackAction(event({ name: 'shop' }))).toMatchObject(busy);
		expect(state.calls).toEqual([]);
	});

	it('rewrites the file and brings the stack up', async () => {
		expect(await updateStackAction(event({ name: 'shop', compose }))).toMatchObject({
			ok: true,
			name: 'shop'
		});
		expect(state.calls).toEqual(['getStack shop', 'updateStack shop', 'stackJob shop up']);
		state.fail.set('getStack', new StackError('not_found', 'no such stack'));
		expect(await updateStackAction(event({ name: 'gone', compose }))).toMatchObject({
			ok: false,
			error: m.docker_error_not_found()
		});
	});

	// regression: the file was judged for seconds after the look, and written over running work
	it('looks again right before it writes the file', async () => {
		state.beginsMeanwhile = true;
		expect(await updateStackAction(event({ name: 'shop', compose }))).toMatchObject({
			ok: false,
			error: m.docker_stack_error_running()
		});
		expect(state.calls).toEqual(['getStack shop']);
	});

	// regression: the page said it failed, and the new file was in place for the next start
	it('leaves the file alone while the line of heavy work is full', async () => {
		state.fail.set('place', new BusyError('the line is full'));
		expect(await updateStackAction(event({ name: 'shop', compose }))).toMatchObject({
			ok: false,
			error: 'the line is full'
		});
		expect(state.calls.filter((c) => c.startsWith('updateStack'))).toEqual([]);
	});

	it('runs only the verbs it knows, and removes volumes only when asked', async () => {
		expect(await stackVerbAction(event({ name: 'shop', verb: 'exec' }))).toMatchObject({
			ok: false
		});
		expect(await stackVerbAction(event({ name: 'shop', verb: 'down' }))).toMatchObject({
			ok: true,
			verb: 'down'
		});
		expect(
			await stackVerbAction(event({ name: 'shop', verb: 'down', removeVolumes: '1' }))
		).toMatchObject({ ok: true, removeVolumes: true });
		expect(state.calls.filter((c) => c.startsWith('stackJob'))).toEqual([
			'stackJob shop down',
			'stackJob shop down volumes'
		]);
		expect(state.audits.map((a) => a.action)).toEqual(['docker.stack.down', 'docker.stack.down']);
	});

	it('removes a stack by itself, and an app of the store with its record', async () => {
		expect(
			await deleteStackAction(event({ name: 'shop', removeVolumes: '1', forget: '1' }))
		).toMatchObject({ ok: true, jobId: 'job-2' });
		expect(state.calls).toContain('deleteStack shop volumes=true forget=true');
		state.calls = [];
		state.install = { id: 'shop' };
		expect(await deleteStackAction(event({ name: 'shop' }))).toMatchObject({
			ok: true,
			jobId: 'job-store'
		});
		expect(state.calls).toEqual(['getStack shop', 'removeInstall volumes=false']);
		expect(state.audits.map((a) => a.action)).toEqual([
			'docker.stack.delete',
			'docker.stack.delete'
		]);
	});
});
