// audit 2026-12-23: no test loaded this module. What each action asks of the agent, what it refuses
// before that, what a second action on the same files hears and what the audit log keeps are tried
// here, against an agent that only notes what it was asked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

type Run = (emit: (line: string) => void, signal: AbortSignal) => Promise<unknown>;
const state = vi.hoisted(() => ({
	audits: [] as { action: string; target: string; detail: unknown }[],
	calls: [] as [string, unknown][],
	jobs: [] as string[],
	fail: null as Error | null,
	/** Held work: the agent answers once this is settled. */
	hold: null as Promise<void> | null,
	dropped: 0
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_who: string, action: string, target: string, detail: unknown) =>
		state.audits.push({ action, target, detail })
}));
vi.mock('#lib/server/host/files-view.js', () => ({
	invalidateListings: () => void state.dropped++
}));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: async (op: string, params: { paths?: string[] }) => {
			if (op === 'fs.realpath') return { paths: params.paths };
			state.calls.push([op, params]);
			await state.hold;
			if (state.fail) throw state.fail;
			return op === 'fs.search'
				? { matches: [{ path: '/srv/a.txt' }], truncated: false, incomplete: false }
				: { ok: true };
		}
	}
}));
vi.mock('#lib/server/platform/jobs.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/platform/jobs.js')>()),
	startJob: (kind: string, run: Run) => {
		state.jobs.push(kind);
		const done = run(() => undefined, new AbortController().signal);
		done.catch(() => undefined);
		return { id: `job-${state.jobs.length}`, done };
	},
	handOver: async (job: { done: Promise<unknown> }) => {
		await job.done;
		return {};
	}
}));

import { fileActions } from './file-actions.js';
import * as m from '#lib/paraglide/messages.js';

const act = fileActions();
const post = (name: string, fields: Record<string, string>) =>
	act[name]({
		locals: { user: { username: 'admin' } },
		request: new Request('http://x/files', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent);

beforeEach(() => {
	Object.assign(state, { audits: [], calls: [], jobs: [], fail: null, hold: null, dropped: 0 });
});

describe('a change of files', () => {
	it('asks the agent for it, notes it in the audit log and drops the listings', async () => {
		expect(await post('mkdir', { dir: '/srv', name: 'new' })).toEqual({
			kind: 'mkdir',
			ok: true,
			path: '/srv/new'
		});
		expect(state.calls).toEqual([['fs.mkdir', { path: '/srv/new' }]]);
		expect(state.audits).toMatchObject([{ action: 'files.mkdir', target: '/srv/new' }]);
		expect(state.dropped).toBe(1);
	});

	it('never writes over a file that is there', async () => {
		await post('touch', { dir: '/srv', name: 'a.txt' });
		await post('rename', { from: '/srv/a.txt', name: 'b.txt' });
		expect(state.calls).toMatchObject([
			['fs.write', { path: '/srv/a.txt', createOnly: true }],
			['fs.rename', { from: '/srv/a.txt', to: '/srv/b.txt', overwrite: false }]
		]);
	});

	it('refuses a name that leads elsewhere, and a field nobody asked for', async () => {
		for (const name of ['../etc', '..', '.', 'a/b', ''])
			expect(await post('mkdir', { dir: '/srv', name })).toMatchObject({
				ok: false,
				error: m.files_error_invalid(),
				fieldErrors: { name: m.files_error_field() }
			});
		expect(await post('mkdir', { dir: 'srv', name: 'a' })).toMatchObject({ ok: false });
		expect(await post('mkdir', { dir: '/srv', name: 'a', mode: '777' })).toMatchObject({
			ok: false
		});
		expect(state.calls).toEqual([]);
		expect(state.audits).toEqual([]);
	});

	it('says why it failed, and the audit log keeps the failure', async () => {
		state.fail = new Error('no space left on device');
		const r = await post('delete', { path: '/srv/old', recursive: '1' });
		expect(r).toMatchObject({ kind: 'delete', ok: false });
		expect(state.audits).toEqual([
			{
				action: 'files.delete.failed',
				target: '/srv/old',
				detail: { error: 'no space left on device' }
			}
		]);
	});
});

describe('the owner and the rights of a file', () => {
	const same = {
		path: '/srv/a',
		mode: '644',
		user: 'root',
		group: 'root',
		recursive: '0',
		origMode: '644',
		origUser: 'root',
		origGroup: 'root'
	};
	const ops = () => state.calls.map(([op]) => op);

	it('changes only what differs from what the window showed', async () => {
		await post('perms', same);
		expect(ops()).toEqual([]);
		await post('perms', { ...same, mode: '600' });
		expect(state.calls).toEqual([['fs.chmod', { path: '/srv/a', mode: 0o600, recursive: false }]]);
		state.calls = [];
		await post('perms', { ...same, group: 'www-data' });
		expect(ops()).toEqual(['fs.chown']);
	});

	it('sets both for everything inside when asked to, also when the folder itself has them', async () => {
		await post('perms', { ...same, recursive: '1' });
		expect(ops()).toEqual(['fs.chmod', 'fs.chown']);
	});

	it('refuses rights that are none', async () => {
		expect(await post('perms', { ...same, mode: '888' })).toMatchObject({
			fieldErrors: { mode: m.files_error_field() }
		});
	});
});

describe('two at once', () => {
	it('refuses work on files another one holds, inside them too, and takes them again after it', async () => {
		let go = () => {};
		state.hold = new Promise((r) => (go = r));
		const first = post('delete', { path: '/srv/shop', recursive: '1' });
		await vi.waitFor(() => expect(state.calls).toHaveLength(1));
		expect(await post('delete', { path: '/srv/shop/logs', recursive: '1' })).toMatchObject({
			ok: false,
			error: m.files_error_busy({ path: '/srv/shop' })
		});
		expect(state.calls).toHaveLength(1);
		go();
		expect(await first).toMatchObject({ ok: true });
		state.hold = null;
		expect(await post('delete', { path: '/srv/shop/logs', recursive: '1' })).toMatchObject({
			ok: true
		});
	});

	it('lets go of the files of work that failed', async () => {
		state.fail = new Error('gone');
		await post('delete', { path: '/srv/x', recursive: '0' });
		state.fail = null;
		expect(await post('delete', { path: '/srv/x', recursive: '0' })).toMatchObject({ ok: true });
	});
});

describe('archives', () => {
	it('refuses a list of files that is not one', async () => {
		const form = { dir: '/srv', name: 'all', format: 'zip' };
		for (const paths of ['[]', '["srv"]', '{}', 'x'])
			expect(await post('compress', { ...form, paths })).toMatchObject({ ok: false });
		expect(state.jobs).toEqual([]);
		expect(await post('compress', { ...form, format: 'exe', paths: '["/srv/a"]' })).toMatchObject({
			fieldErrors: { format: m.files_error_field() }
		});
	});

	it('names the archive after its format and answers the job', async () => {
		expect(
			await post('compress', { dir: '/srv', name: 'all', format: 'zip', paths: '["/srv/a"]' })
		).toMatchObject({ ok: true, archive: '/srv/all.zip', jobId: 'job-1' });
	});
});

describe('the search', () => {
	it('changes nothing: no audit row, and the listings stay', async () => {
		expect(await post('search', { dir: '/srv', query: 'a' })).toMatchObject({
			ok: true,
			results: [{ path: '/srv/a.txt' }]
		});
		expect(await post('search', { dir: '/srv', query: ' ' })).toMatchObject({
			ok: false,
			error: m.files_error_invalid()
		});
		expect(state.audits).toEqual([]);
		expect(state.dropped).toBe(0);
	});
});

it('a page that embeds the manager gets every action under its own prefix', () => {
	expect(Object.keys(fileActions('fs_'))).toEqual(Object.keys(act).map((k) => `fs_${k}`));
});
