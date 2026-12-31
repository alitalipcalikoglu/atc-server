// regression: of this module only the install form was loaded by a test. What the other
// actions of the store refuse, how a failure is told, and what reaches the audit log are tried here;
// the work itself is `store.ts`, `update.ts` and `sources.ts`, which have their own tests.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const state = vi.hoisted(() => ({
	audits: [] as { action: string; target: string; detail: unknown }[],
	calls: [] as unknown[][],
	/** What the next call into the store or the templates throws. */
	fail: null as Error | null,
	busy: false,
	repos: 0,
	installed: true,
	own: true,
	asks: [] as object[],
	/** Docker's state; null: nothing was heard from it. */
	docker: null as { running: boolean } | null
}));
const step = vi.hoisted(() => (name: string, ...rest: unknown[]) => {
	state.calls.push([name, ...rest]);
	if (state.fail) throw state.fail;
});
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_who: string, action: string, target: string, detail: unknown) =>
		state.audits.push({ action, target, detail })
}));
vi.mock('#lib/server/backup/backup-repos.js', () => ({
	listRepos: () => Array.from({ length: state.repos })
}));
vi.mock('#lib/server/docker/docker-actions.js', () => ({
	statusFor: () =>
		state.docker ? Promise.resolve(state.docker) : Promise.reject(new Error('gone'))
}));
vi.mock('./install-views.js', () => ({
	updateQuestions: () => ({ fields: state.asks, compose: '' })
}));
vi.mock('#lib/server/docker/stack-turn.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/docker/stack-turn.js')>()),
	stackWork: () => state.busy
}));
vi.mock('./store.js', async (orig) => ({
	...(await orig<typeof import('./store.js')>()),
	installTemplate: async (input: { stack: string }) => {
		await Promise.resolve();
		step('install', input.stack);
		return {
			job: { id: 'job-1' },
			stack: input.stack,
			notes: [],
			secrets: ['hunter2'],
			site: null
		};
	},
	getInstall: (stack: string) =>
		state.installed ? { stack, name: 'Demo', version: '1' } : undefined,
	removeInstall: (row: { stack: string }, data: boolean) => {
		step('remove', row.stack, { data });
		return { id: 'job-3' };
	}
}));
vi.mock('./templates.js', async (orig) => ({
	...(await orig<typeof import('./templates.js')>()),
	findTemplate: (ref: string) =>
		ref === 'builtin:demo'
			? {
					template: {
						id: 'demo',
						version: '1',
						compose: '',
						fields: [],
						web: { domain: 'required' }
					}
				}
			: ref === 'builtin:vault'
				? {
						template: {
							id: 'vault',
							version: '1',
							compose: '',
							fields: [],
							web: { https: 'required' }
						}
					}
				: undefined
}));
vi.mock('./update.js', async (orig) => ({
	...(await orig<typeof import('./update.js')>()),
	updateInstall: (row: { stack: string }, backup: boolean, _a: unknown, _b: unknown, o: object) => {
		step('update', row.stack, { backup, ...o });
		return { id: 'job-2' };
	}
}));
vi.mock('./source-updates.js', async (orig) => ({
	...(await orig<typeof import('./source-updates.js')>()),
	applyPending: (id: string) => {
		step('apply', id);
		return { id, version: '2' };
	}
}));
vi.mock('./sources.js', async (orig) => ({
	...(await orig<typeof import('./sources.js')>()),
	getOwnTemplate: (id: string) => (state.own ? { id } : undefined),
	saveOwnTemplate: (t: { id: string }, previous: string | null, _db: unknown, source: unknown) =>
		step('save', t.id, previous, source),
	removeOwnTemplate: (id: string) => step('removeTemplate', id),
	draftFromSource: () => Promise.reject(state.fail ?? new Error('no draft in this test'))
}));

import * as actions from './actions.js';
import { ImportError, SourceError } from './sources.js';
import { StoreError } from '#lib/server/store/store.js';
import { StackError } from '#lib/server/docker/stacks.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';

const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		request: new Request('http://x/store', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;
const audited = () => state.audits.map((a) => a.action);

beforeEach(() => {
	Object.assign(state, {
		audits: [],
		calls: [],
		fail: null,
		busy: false,
		repos: 0,
		installed: true,
		own: true,
		asks: [],
		docker: { running: true }
	});
});

describe('installing a template', () => {
	const form = { ref: 'builtin:demo', stack: 'demo', domain: 'demo.example.com' };
	const install = (over: Record<string, string> = {}) =>
		actions.storeInstallAction(event({ ...form, ...over }));

	it('shows the generated passwords once and keeps them out of the audit log', async () => {
		expect(await install()).toMatchObject({ ok: true, jobId: 'job-1', secrets: ['hunter2'] });
		expect(audited()).toEqual(['store.install']);
		expect(JSON.stringify(state.audits)).not.toContain('hunter2');
	});

	it('names the field that is wrong before anything is installed', async () => {
		expect(await install({ stack: 'Not A Name' })).toMatchObject({
			fieldErrors: { stack: m.docker_stack_error_name() }
		});
		expect(await install({ domain: 'http://x' })).toMatchObject({
			fieldErrors: { domain: m.store_error_domain() }
		});
		expect(await install({ domain: '' })).toMatchObject({
			fieldErrors: { domain: m.store_error_domain_required() }
		});
		// found on a live server: installed at a plain http address it showed an empty page
		expect(await install({ ref: 'builtin:vault', domain: 'a.example.com' })).toMatchObject({
			fieldErrors: { domain: m.store_error_https_required() }
		});
		expect(await install({ ref: 'builtin:gone' })).toMatchObject({
			ok: false,
			error: m.store_error_template_gone()
		});
		expect(state.calls).toEqual([]);
	});

	// found on a new server 2026-12-25: an unhandled error, told as "the server cannot be reached"
	it('says that Docker is missing before anything is made', async () => {
		state.docker = { running: false };
		expect(await install()).toMatchObject({ ok: false, error: m.db_error_no_docker() });
		// no answer is not "Docker is not installed"
		state.docker = null;
		expect(await install()).toMatchObject({
			ok: false,
			error: m.action_unread({ reason: 'gone' })
		});
		expect([state.calls, audited()]).toEqual([[], []]);
	});

	it('tells each refusal of the store at the field it belongs to', async () => {
		state.fail = new StoreError('exists', 'demo');
		expect(await install()).toMatchObject({
			fieldErrors: { stack: m.docker_stack_error_exists() }
		});
		state.fail = new StoreError('domain_taken', 'demo.example.com');
		expect(await install()).toMatchObject({
			fieldErrors: { domain: m.sites_error_domain_taken({ domains: 'demo.example.com' }) }
		});
		state.fail = new StoreError('old_data', 'demo_db');
		expect(await install()).toMatchObject({
			fieldErrors: { stack: m.store_error_old_data({ volumes: 'demo_db' }) }
		});
		state.fail = new StackError('invalid', 'no services');
		expect(await install()).toMatchObject({
			error: m.store_error_compose({ detail: 'no services' })
		});
		expect(audited()).toEqual([]);
	});

	it('marks a refusal that passes by itself, and hands on what it does not know', async () => {
		state.fail = new JobConflictError('store:demo', 'store:demo');
		expect(await install()).toMatchObject({ ok: false, reason: 'conflict' });
		state.fail = new BusyError('three at work');
		expect(await install()).toMatchObject({ reason: 'busy', error: 'three at work' });
		state.fail = new TypeError('a mistake of the panel');
		await expect(install()).rejects.toThrow('a mistake of the panel');
	});
});

describe('updating and removing an installation', () => {
	it('backs up first only where there is a repository to back up to', async () => {
		const update = () =>
			actions.storeUpdateAction(event({ stack: 'demo', backup: 'on', overwrite: 'on' }));
		// regression: the last repository went while the window was open, and it updated without one
		expect(await update()).toMatchObject({ ok: false, error: m.store_error_no_backup() });
		expect(state.calls).toEqual([]);
		state.repos = 1;
		expect(await update()).toMatchObject({ ok: true, jobId: 'job-2' });
		expect(state.calls).toEqual([
			['update', 'demo', { backup: true, overwrite: true, answers: {} }]
		]);
	});

	it('asks what the new version needs at its fields, and hands the answers on', async () => {
		const base = { required: true, generate: false, label: 'x' };
		state.asks = [
			{ ...base, key: 'HOST', type: 'text' },
			{ ...base, key: 'PW', type: 'password' }
		];
		const update = (more: Record<string, string>) =>
			actions.storeUpdateAction(event({ stack: 'demo', backup: 'off', ...more }));
		const bad = await update({ field_HOST: '', field_PW: 'abc', confirm_PW: 'abd' });
		expect(Object.keys((bad as { fieldErrors: object }).fieldErrors)).toEqual([
			'field_HOST',
			'confirm_PW'
		]);
		await update({ field_HOST: 'h', field_PW: 'abc', confirm_PW: 'abc' });
		expect(state.calls).toEqual([
			['update', 'demo', { backup: false, overwrite: false, answers: { HOST: 'h', PW: 'abc' } }]
		]);
	});

	// found by this test: both answers were the English words of the error
	it('says that the template is gone in the words of the panel', async () => {
		state.fail = new StoreError('not_found', 'template not found');
		expect(await actions.storeUpdateAction(event({ stack: 'demo', backup: 'off' }))).toMatchObject({
			ok: false,
			error: m.store_error_template_gone()
		});
	});

	it('removes the data only when asked to, and nothing while the stack is being written', async () => {
		const remove = (removeData: string) =>
			actions.storeRemoveAction(event({ stack: 'demo', removeData }));
		expect(await remove('off')).toMatchObject({ ok: true, jobId: 'job-3' });
		await remove('on');
		expect(state.calls).toEqual([
			['remove', 'demo', { data: false }],
			['remove', 'demo', { data: true }]
		]);
		state.busy = true;
		expect(await remove('on')).toMatchObject({ ok: false, error: m.store_error_busy() });
		expect(state.calls).toHaveLength(2);
	});

	it('says that the installation is gone', async () => {
		state.installed = false;
		const gone = { ok: false, error: m.store_error_install_gone() };
		expect(await actions.storeUpdateAction(event({ stack: 'demo', backup: 'off' }))).toMatchObject(
			gone
		);
		expect(
			await actions.storeRemoveAction(event({ stack: 'demo', removeData: 'on' }))
		).toMatchObject(gone);
		expect(state.calls).toEqual([]);
	});
});

describe('templates of one’s own', () => {
	const app = JSON.stringify({
		id: 'mine',
		name: 'Mine',
		version: '1',
		description: { en: 'Mine', tr: 'Benim' },
		category: 'development',
		fields: []
	});
	const save = (over: Record<string, string> = {}) =>
		actions.templateSaveAction(
			event({ previous: '', app, compose: 'services:\n  a:\n    image: a:1\n', ...over })
		);

	it('says where the description of a template is wrong', async () => {
		const broken = await save({ app: '{' });
		expect(broken).toMatchObject({ ok: false });
		expect(Object.keys((broken as { fieldErrors: object }).fieldErrors)).toEqual(['app']);
		expect(await save({ app: '[]' })).toMatchObject({ ok: false });
		expect(await save({ source: '{"kind":"nowhere"}' })).toMatchObject({ ok: false });
		expect(state.calls).toEqual([]);
	});

	it('refuses an id that is taken at its field', async () => {
		state.fail = new SourceError('exists', 'mine');
		const r = await save();
		expect(r).toMatchObject({
			kind: 'templateSave',
			fieldErrors: { app: m.store_template_error_exists() }
		});
		state.fail = new SourceError('limit', 'too many');
		expect(await save()).toMatchObject({ fieldErrors: { app: m.store_error_limit() } });
		expect(audited()).toEqual(['store.template.create.failed', 'store.template.create.failed']);
	});

	it('removes one, and says when it is gone already', async () => {
		expect(await actions.templateRemoveAction(event({ id: 'mine' }))).toMatchObject({ ok: true });
		expect(audited()).toEqual(['store.template.remove']);
		state.own = false;
		expect(await actions.templateRemoveAction(event({ id: 'mine' }))).toMatchObject({
			error: m.store_template_error_gone()
		});
	});

	it('takes what waits at the source, and keeps a failure in the audit log', async () => {
		expect(await actions.templateApplyAction(event({ id: 'mine', revision: 'r1' }))).toMatchObject({
			ok: true,
			version: '2'
		});
		state.fail = new SourceError('no_pending', 'mine');
		expect(await actions.templateApplyAction(event({ id: 'mine', revision: 'r1' }))).toMatchObject({
			error: m.store_source_nothing()
		});
		state.fail = new SourceError('changed', 'mine');
		expect(await actions.templateApplyAction(event({ id: 'mine', revision: 'r1' }))).toMatchObject({
			error: m.store_source_changed()
		});
		expect(audited()).toEqual([
			'store.template.source.apply',
			'store.template.source.apply.failed',
			'store.template.source.apply.failed'
		]);
	});

	it('gives every reason a source cannot be read in the words of the panel', async () => {
		const read = async (reason: ImportError['reason']) => {
			state.fail = new ImportError(reason);
			const r = await actions.templateImportAction(event({ address: 'https://git.test/a' }));
			return (r as { fieldErrors: Record<string, string> }).fieldErrors.address;
		};
		expect(await read({ code: 'address' })).toBe(m.store_import_error_address());
		expect(await read({ code: 'arch', architectures: [] })).toBe(
			m.store_import_error_arch({ list: '-' })
		);
		expect(await read({ code: 'fetch', fetch: 'not_git', detail: '' })).toBe(
			m.store_import_error_not_git()
		);
		expect(
			await read({
				code: 'compose',
				problems: [
					{ code: 'build', service: 'web' },
					{ code: 'no_image', service: 'db' }
				]
			})
		).toBe(
			`${m.store_import_problem_build({ service: 'web' })} ${m.store_import_problem_no_image({ service: 'db' })}`
		);
	});
});
