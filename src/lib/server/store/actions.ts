// Form actions of the app store page. Every change is audited under `store.*`; answers and
// generated passwords never reach the audit log.
import { stackWork } from '#lib/server/docker/stack-turn.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { fake } from '#lib/server/fake.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { StackError } from '#lib/server/docker/stacks.js';
import { statusFor } from '#lib/server/docker/docker-actions.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { pointDomains } from '#lib/server/sites/site-actions.js';
import { STACK_NAME } from '#lib/docker.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import {
	type AnswerProblem,
	answerProblems,
	isDomain,
	STORE_ID,
	type StoreTemplate,
	templateSchema
} from '#lib/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { webOf } from '#lib/server/store/web-target.js';
import { getDb } from '#lib/server/db/index.js';
import { getInstall, installTemplate, removeInstall, StoreError } from '#lib/server/store/store.js';
import { updateQuestions } from '#lib/server/store/install-views.js';
import { siteDomain, siteHttps } from '#lib/server/store/store.js';
import { setInstallAddress } from '#lib/server/store/address.js';
import { recoverInstall, updateInstall } from '#lib/server/store/update.js';
import {
	draftFromSource,
	getOwnTemplate,
	ImportError,
	removeOwnTemplate,
	saveOwnTemplate,
	SourceError,
	templateProblem,
	type ImportDeps
} from './sources.js';
import { applyPending, checkTemplateSource } from './source-updates.js';
import { agent } from '#lib/server/agent/client.js';
import { readSource } from './source.js';
import {
	ownTemplateView,
	type StoreSource,
	templateSourceSchema,
	type TemplateSource
} from '#lib/store.js';

const AREA = 'store';
const ANSWER_PROBLEMS: Record<AnswerProblem, () => string> = {
	required: m.store_error_required,
	address: m.store_error_address,
	invalid: m.store_error_answer
};

/** One field for each question, and its repeat for a password. */
const answerFields = (fields: readonly { key: string; type: string }[]) =>
	Object.fromEntries(
		fields
			.flatMap((f) => [`field_${f.key}`, ...(f.type === 'password' ? [`confirm_${f.key}`] : [])])
			.map((name) => [name, z.string().max(2000).default('')])
	);
/** The answers a form sent, and what is wrong with them, at their fields. */
function readAnswers(
	t: Pick<StoreTemplate, 'fields' | 'compose'>,
	sent: Record<string, string | undefined>
): { answers: Record<string, string>; errors: Record<string, string> } {
	const answers = Object.fromEntries(t.fields.map((f) => [f.key, sent[`field_${f.key}`] ?? '']));
	const errors: Record<string, string> = {};
	for (const [k, code] of Object.entries(answerProblems(t, answers)))
		errors[`field_${k}`] = ANSWER_PROBLEMS[code]();
	for (const f of t.fields)
		if (f.type === 'password' && answers[f.key] !== (sent[`confirm_${f.key}`] ?? ''))
			errors[`confirm_${f.key}`] = m.account_password_mismatch();
	return { answers, errors };
}

/**
 * The form of one template: the fixed fields and one for each of its questions, nothing else. What
 * a value may be is said below, in the words of its field; here only what the form may hold.
 */
const installForm = (fields: readonly { key: string; type: string }[]) =>
	z
		.object({
			ref: z.string().max(200),
			stack: z.string().max(200).default(''),
			domain: z.string().max(300).default(''),
			https: z.literal('on').optional(),
			dns: z.enum(['0', '1']).optional(),
			gate: z.enum(['0', '1']).optional(),
			...answerFields(fields)
		})
		.strict();

export async function storeInstallAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	let found: ReturnType<typeof findTemplate>;
	const parsed = await parseForm(event.request, (raw) => {
		const ref = raw.ref ?? '';
		found = ref.length <= 200 ? findTemplate(ref) : undefined;
		return installForm(found?.template.fields ?? []);
	});
	if (!found) return invalid('storeInstall', m.store_error_template_gone());
	if (!parsed.data) return invalid('storeInstall', m.error_form_invalid(), parsed.fieldErrors);
	const sent: Record<string, string | undefined> = parsed.data;
	const get = (k: string): string => sent[k] ?? '';
	const ref = get('ref');
	const stack = get('stack').trim();
	const domain = get('domain').trim().toLowerCase();
	const fieldErrors: Record<string, string> = {};
	if (!STACK_NAME.test(stack)) fieldErrors.stack = m.docker_stack_error_name();
	if (domain && !isDomain(domain)) fieldErrors.domain = m.store_error_domain();
	if (!domain && found.template.web?.domain === 'required')
		fieldErrors.domain = m.store_error_domain_required();
	if (domain && get('https') !== 'on' && found.template.web?.https === 'required')
		fieldErrors.domain = m.store_error_https_required();
	const { answers, errors } = readAnswers(found.template, sent);
	Object.assign(fieldErrors, errors);
	if (Object.keys(fieldErrors).length)
		return invalid('storeInstall', m.error_form_invalid(), fieldErrors);
	// a caller that does not say it (the API) gets what the template asks for
	const gate = sent.gate === undefined ? Boolean(found.template.web?.unclaimed) : sent.gate === '1';
	// said before anything is made: without Docker the first question to it was an error page, which
	// the window could only tell as "the server cannot be reached" (found on a new server, 2026-12-25)
	const noDocker = await needsDocker('storeInstall', statusFor(event));
	if (noDocker) return noDocker;
	// asked for in the window: the domain is pointed here; a failure is reported only
	const point = get('dns') === '1' ? { point: (d: string) => pointDomains([d]) } : {};
	try {
		const r = await installTemplate(
			{ ref, stack, domain: domain || null, https: get('https') === 'on', answers, gate, ...point },
			getLocale()
		);
		audit(
			signedIn(event).username,
			`${AREA}.install`,
			stack,
			{ template: ref, version: found.template.version, site: r.site },
			event.getClientAddress()
		);
		return {
			kind: 'storeInstall',
			ok: true,
			jobId: r.job.id,
			stack: r.stack,
			notes: r.notes,
			secrets: r.secrets,
			site: r.site,
			siteId: r.siteId,
			gate: r.gate,
			kept: r.kept
		};
	} catch (e) {
		if (e instanceof StoreError) {
			if (e.code === 'exists')
				return invalid('storeInstall', m.error_form_invalid(), {
					stack: m.docker_stack_error_exists()
				});
			const domainText = domainProblem(e);
			if (domainText) return invalid('storeInstall', domainText, { domain: domainText });
			if (e.code === 'old_data') {
				const old = m.store_error_old_data({ volumes: e.message });
				return invalid('storeInstall', old, { stack: old });
			}
			return invalid('storeInstall', m.store_error_template_gone());
		}
		if (e instanceof StackError)
			return invalid('storeInstall', m.store_error_compose({ detail: e.message }));
		if (e instanceof JobConflictError)
			return { ...invalid('storeInstall', m.store_error_busy()), reason: 'conflict' };
		// the line of heavy work is full: nothing was made
		if (e instanceof BusyError) return { ...invalid('storeInstall', e.message), reason: 'busy' };
		throw e;
	}
}

/** What a domain that cannot be used is told as, at its field; null for another kind of trouble. */
function domainProblem(e: StoreError): string | null {
	if (e.code === 'domain_taken') return m.sites_error_domain_taken({ domains: e.message });
	if (e.code === 'https_required') return m.store_error_https_required();
	if (e.code === 'domain') return m.store_error_site({ detail: e.message });
	if (e.code === 'open_ports') return m.store_error_open_ports({ ports: e.message });
	return null;
}

/** The address an installed app is reached at: a site of its own, or the one it has. */
export async function storeAddressAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({
				stack: z.string().regex(STACK_NAME),
				domain: z.string().max(300).default(''),
				https: z.literal('on').optional(),
				dns: z.enum(['0', '1']).optional(),
				gate: z.enum(['0', '1']).optional()
			})
			.strict()
	);
	const row = p.data && getInstall(p.data.stack);
	if (!p.data || !row) return invalid('storeAddress', m.store_error_install_gone());
	// of this app alone, without a question to Docker: every app was read for it
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId))?.template;
	const web = t && webOf(row, t, getDb());
	const own = siteDomain(row, getDb());
	const domain = own ?? p.data.domain.trim().toLowerCase();
	const https = p.data.https === 'on';
	const wrong = !isDomain(domain)
		? m.store_error_domain()
		: web?.https === 'required' && !(own ? siteHttps(row, getDb()) : https)
			? m.store_error_https_required()
			: null;
	if (wrong) return invalid('storeAddress', wrong, { domain: wrong });
	try {
		const r = await setInstallAddress(row, {
			domain,
			https,
			gate: p.data.gate === undefined ? Boolean(web?.unclaimed) : p.data.gate === '1',
			...(p.data.dns === '1' ? { point: (d: string) => pointDomains([d]) } : {})
		});
		audit(
			signedIn(event).username,
			`${AREA}.address`,
			row.stack,
			{ domain: r.domain, site: r.made ? 'made' : 'there' },
			event.getClientAddress()
		);
		return { kind: 'storeAddress', ok: true, jobId: r.job.id };
	} catch (e) {
		if (e instanceof StoreError) {
			const text = domainProblem(e);
			if (text) return invalid('storeAddress', text, { domain: text });
			return invalid(
				'storeAddress',
				e.code === 'running'
					? m.store_error_busy()
					: e.code === 'unfinished'
						? m.store_error_unfinished()
						: m.store_error_template_gone()
			);
		}
		if (e instanceof JobConflictError) return invalid('storeAddress', m.store_error_busy());
		if (e instanceof BusyError) return { ...invalid('storeAddress', e.message), reason: 'busy' };
		throw e;
	}
}

export async function storeUpdateAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const found: {
		row?: ReturnType<typeof getInstall>;
		asks?: ReturnType<typeof updateQuestions>;
	} = {};
	const p = await parseForm(event.request, (raw) => {
		if (STACK_NAME.test(raw.stack ?? '')) found.row = getInstall(raw.stack);
		if (found.row) found.asks = updateQuestions(found.row);
		return z
			.object({
				stack: z.string().regex(STACK_NAME),
				backup: z.enum(['on', 'off']),
				/** The window showed that the file was edited by hand and what the update changes. */
				overwrite: z.enum(['on']).optional(),
				...answerFields(found.asks?.fields ?? [])
			})
			.strict();
	});
	const { row } = found;
	if (!row) return invalid('storeUpdate', m.store_error_install_gone());
	// (also a field that is asked no more, or not yet when the window was opened)
	if (!p.data) return invalid('storeUpdate', m.error_form_invalid(), p.fieldErrors);
	const { answers, errors } = readAnswers(found.asks ?? { fields: [], compose: '' }, p.data);
	if (Object.keys(errors).length) return invalid('storeUpdate', m.error_form_invalid(), errors);
	const overwrite = p.data.overwrite === 'on';
	const backup = p.data.backup === 'on';
	// asked for a backup, and the last repository went while the window was open: never without one
	if (backup && listRepos().length === 0) return invalid('storeUpdate', m.store_error_no_backup());
	let refused: string | null = null;
	const started = startAudited(
		event,
		AREA,
		'update',
		row.stack,
		() => {
			try {
				return updateInstall(row, backup, undefined, undefined, { overwrite, answers });
			} catch (e) {
				if (e instanceof StoreError)
					refused =
						e.code === 'answers'
							? m.store_error_answers()
							: e.code === 'unfinished'
								? m.store_error_unfinished()
								: m.store_error_template_gone();
				throw e;
			}
		},
		m.store_error_busy(),
		{ from: row.version, backup }
	);
	return refused ? invalid('storeUpdate', refused) : started;
}

/** Puts a change that did not end back, without waiting for the next start of the panel. */
export async function storeRecoverAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ stack: z.string().regex(STACK_NAME) }).strict()
	);
	const row = p.data && getInstall(p.data.stack);
	if (!row) return invalid('storeRecover', m.store_error_install_gone());
	if (!row.pendingUpdate) return invalid('storeRecover', m.store_error_nothing_waits());
	return startAudited(
		event,
		AREA,
		'recover',
		row.stack,
		() => {
			const job = recoverInstall(row);
			if (!job) throw new Error(m.store_error_nothing_waits());
			return job;
		},
		m.store_error_busy()
	);
}

export async function storeRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ stack: z.string().regex(STACK_NAME), removeData: z.enum(['on', 'off']) }).strict()
	);
	const row = p.data && getInstall(p.data.stack);
	if (!p.data || !row) return invalid('storeRemove', m.store_error_install_gone());
	// an install or update still writing the stack: removing under it leaves a half
	if (stackWork(row.stack)) return invalid('storeRemove', m.store_error_busy());
	const removeData = p.data.removeData === 'on';
	return guarded(
		event,
		AREA,
		'remove',
		row.stack,
		() => ({ jobId: removeInstall(row, removeData).id, name: row.name }),
		{ removeData }
	);
}

// ---- own templates -----------------------------------------------------------------------------

/** Why a template was not saved, for the whole form and for its field. */
function refusalOf(e: SourceError): [string, Record<string, string>] {
	const text =
		e.code === 'exists'
			? m.store_template_error_exists()
			: e.code === 'limit'
				? m.store_error_limit()
				: m.store_template_error_gone();
	return [text, { app: text }];
}

export async function templateSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({
				previous: z.string().regex(STORE_ID).or(z.literal('')),
				app: z.string().max(64 * 1024),
				compose: z.string().max(64 * 1024),
				/** The source of an imported template, as the import answered it (create only). */
				source: z.string().max(2000).optional()
			})
			.strict()
	);
	if (!p.data) return invalid('templateSave', m.error_form_invalid());
	let json: unknown;
	try {
		json = JSON.parse(p.data.app);
	} catch (e) {
		const text = m.store_template_error_json({ detail: e instanceof Error ? e.message : '' });
		return invalid('templateSave', text, { app: text });
	}
	const parsed = templateSchema.safeParse({
		...(typeof json === 'object' && json !== null ? json : {}),
		compose: p.data.compose
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const text = m.store_template_error_schema({
			path: issue.path.join('.') || '-',
			detail: issue.message
		});
		return invalid(
			'templateSave',
			text,
			issue.path[0] === 'compose' ? { compose: text } : { app: text }
		);
	}
	const problem = templateProblem(parsed.data);
	if (problem) {
		const text = m.store_template_error_schema({ path: 'web', detail: problem });
		return invalid('templateSave', text, { app: text });
	}
	const previous = p.data.previous || null;
	let source: TemplateSource | null = null;
	if (!previous && p.data.source) {
		let raw: unknown = null;
		try {
			raw = JSON.parse(p.data.source);
		} catch {
			/* refused below */
		}
		const got = templateSourceSchema.safeParse(raw);
		if (!got.success) return invalid('templateSave', m.error_form_invalid());
		source = got.data;
	}
	// `guarded` answers a failure itself, in the words of the error: the refusals known here are
	// kept to be told in the panel's language, at their field
	let refused: SourceError | null = null;
	const saved = await guarded(
		event,
		AREA,
		previous ? 'template.update' : 'template.create',
		parsed.data.id,
		() => {
			try {
				saveOwnTemplate(parsed.data, previous, undefined, source);
			} catch (e) {
				if (e instanceof SourceError) refused = e;
				throw e;
			}
			return { id: parsed.data.id };
		},
		{ version: parsed.data.version, ...(source ? { source: source.kind } : {}) }
	);
	return refused ? invalid('templateSave', ...refusalOf(refused)) : saved;
}

export async function templateRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id: z.string().regex(STORE_ID) }).strict());
	const row = p.data && getOwnTemplate(p.data.id);
	if (!row) return invalid('templateRemove', m.store_template_error_gone());
	return guarded(event, AREA, 'template.remove', row.id, () => {
		removeOwnTemplate(row.id);
		return { id: row.id };
	});
}

// ---- templates from a source ----------------------------------------------------------------------

const sourceDeps = async (): Promise<ImportDeps> =>
	fake()
		? (await import('./fake-source.js')).fakeSources()
		: {
				read: (src) => readSource(src),
				image: (image) => agent.call('docker.image.config', { image }, { timeoutMs: 30_000 })
			};

/** Why a source could not be made into a template, in the admin's words. */
export function importErrorText(e: ImportError): string {
	const r = e.reason;
	switch (r.code) {
		case 'address':
			return m.store_import_error_address();
		case 'image':
			return m.store_import_error_image({ detail: r.detail });
		case 'arch':
			return m.store_import_error_arch({ list: r.architectures.join(', ') || '-' });
		case 'fetch':
			return r.fetch === 'not_found'
				? m.store_import_error_not_found({ detail: r.detail })
				: r.fetch === 'not_git'
					? m.store_import_error_not_git()
					: r.fetch === 'too_large'
						? m.store_import_error_too_large()
						: m.store_import_error_unreachable({ detail: r.detail });
		case 'compose':
			return r.problems
				.map((p) =>
					p.code === 'build'
						? m.store_import_problem_build({ service: p.service })
						: p.code === 'no_image'
							? m.store_import_problem_no_image({ service: p.service })
							: p.code === 'env_file'
								? m.store_import_problem_env_file({ service: p.service })
								: p.code === 'local_file'
									? m.store_import_problem_local_file({ path: p.path })
									: p.code === 'too_many_fields'
										? m.store_import_problem_fields()
										: m.store_import_problem_no_services()
				)
				.join(' ');
	}
}

/** Reads a source and answers the template it makes; nothing is stored until the editor saves it. */
export async function templateImportAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ address: z.string().trim().min(1).max(500) }).strict()
	);
	if (!p.data)
		return invalid('templateImport', m.error_form_invalid(), {
			address: m.store_import_error_address()
		});
	try {
		const draft = await draftFromSource(
			p.data.address,
			(address) => ({
				en: m.store_import_description({ address }, { locale: 'en' }),
				tr: m.store_import_description({ address }, { locale: 'tr' })
			}),
			await sourceDeps()
		);
		const view = ownTemplateView(draft.template);
		return {
			kind: 'templateImport',
			ok: true,
			app: view.app,
			compose: view.compose,
			source: JSON.stringify(draft.source)
		};
	} catch (e) {
		if (e instanceof ImportError) {
			const text = importErrorText(e);
			return invalid('templateImport', text, { address: text });
		}
		throw e;
	}
}

/** Reads the template's source now instead of waiting for the night. */
export async function templateCheckAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id: z.string().regex(STORE_ID) }).strict());
	const row = p.data && getOwnTemplate(p.data.id);
	if (!row) return invalid('templateCheck', m.store_template_error_gone());
	const result = await checkTemplateSource(row, undefined, (await sourceDeps()).read);
	audit(
		signedIn(event).username,
		`${AREA}.template.check`,
		row.id,
		{ result },
		event.getClientAddress()
	);
	return { kind: 'templateCheck', ok: true, id: row.id, result };
}

/** Takes the compose file waiting at the source into the template. */
export async function templateApplyAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ id: z.string().regex(STORE_ID), revision: z.string().max(64) }).strict()
	);
	const row = p.data && getOwnTemplate(p.data.id);
	if (!p.data || !row) return invalid('templateApply', m.store_template_error_gone());
	const actor = signedIn(event).username;
	try {
		const t = applyPending(row.id, p.data.revision);
		audit(
			actor,
			`${AREA}.template.source.apply`,
			row.id,
			{ version: t.version },
			event.getClientAddress()
		);
		return { kind: 'templateApply', ok: true, id: t.id, version: t.version };
	} catch (e) {
		if (!(e instanceof SourceError)) throw e;
		audit(
			actor,
			`${AREA}.template.source.apply.failed`,
			row.id,
			{ error: e.message },
			event.getClientAddress()
		);
		return invalid(
			'templateApply',
			e.code === 'no_pending'
				? m.store_source_nothing()
				: e.code === 'changed'
					? m.store_source_changed()
					: e.code === 'fields'
						? m.store_import_problem_fields()
						: m.store_import_error_invalid({ detail: e.message })
		);
	}
}
