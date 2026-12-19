// Form actions of the app store page. Every change is audited under `store.*`; answers and
// generated passwords never reach the audit log.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { JobConflictError } from '#lib/server/jobs.js';
import { listRepos } from '#lib/server/backup-repos.js';
import { StackError } from '#lib/server/stacks.js';
import { STACK_NAME } from '#lib/docker.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import { answerProblems, isDomain, STORE_ID, templateSchema } from '#lib/store.js';
import {
	findTemplate,
	getInstall,
	installTemplate,
	removeInstall,
	StoreError,
	updateInstall
} from './store.js';
import {
	addCatalog,
	getCatalog,
	getOwnTemplate,
	refreshCatalog,
	removeCatalog,
	removeOwnTemplate,
	saveOwnTemplate,
	SourceError,
	templateProblem
} from './sources.js';

const AREA = 'store';
const answerProblemText = (code: 'required' | 'invalid' | 'quote'): string =>
	code === 'required'
		? m.store_error_required()
		: code === 'quote'
			? m.store_error_quote()
			: m.store_error_answer();

export async function storeInstallAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const form = await event.request.formData();
	const get = (k: string) => {
		const v = form.get(k);
		return typeof v === 'string' ? v : '';
	};
	const ref = get('ref');
	const found = ref.length <= 200 ? findTemplate(ref) : undefined;
	if (!found) return invalid('storeInstall', m.store_error_template_gone());
	const stack = get('stack').trim();
	const domain = get('domain').trim().toLowerCase();
	const fieldErrors: Record<string, string> = {};
	if (!STACK_NAME.test(stack)) fieldErrors.stack = m.docker_stack_error_name();
	if (domain && !isDomain(domain)) fieldErrors.domain = m.store_error_domain();
	if (!domain && found.template.web?.domain === 'required')
		fieldErrors.domain = m.store_error_domain_required();
	const answers = Object.fromEntries(
		found.template.fields.map((f) => [f.key, get(`field_${f.key}`)])
	);
	for (const [k, code] of Object.entries(answerProblems(found.template, answers)))
		fieldErrors[`field_${k}`] = answerProblemText(code);
	if (Object.keys(fieldErrors).length)
		return invalid('storeInstall', m.error_form_invalid(), fieldErrors);
	try {
		const r = await installTemplate(
			{ ref, stack, domain: domain || null, https: get('https') === 'on', answers },
			getLocale()
		);
		audit(
			event.locals.user!.username,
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
			site: r.site
		};
	} catch (e) {
		if (e instanceof StoreError) {
			if (e.code === 'exists')
				return invalid('storeInstall', m.error_form_invalid(), {
					stack: m.docker_stack_error_exists()
				});
			if (e.code === 'domain')
				return invalid('storeInstall', m.store_error_site({ detail: e.message }), {
					domain: m.store_error_site({ detail: e.message })
				});
			return invalid('storeInstall', m.store_error_template_gone());
		}
		if (e instanceof StackError)
			return invalid('storeInstall', m.store_error_compose({ detail: e.message }));
		if (e instanceof JobConflictError) return invalid('storeInstall', m.store_error_busy());
		throw e;
	}
}

export async function storeUpdateAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ stack: z.string().regex(STACK_NAME), backup: z.enum(['on', 'off']) }).strict()
	);
	const row = p.data && getInstall(p.data.stack);
	if (!p.data || !row) return invalid('storeUpdate', m.store_error_install_gone());
	const backup = p.data.backup === 'on' && listRepos().length > 0;
	try {
		return startAudited(
			event,
			AREA,
			'update',
			row.stack,
			() => updateInstall(row, backup),
			m.store_error_busy(),
			{ from: row.version, backup }
		);
	} catch (e) {
		if (e instanceof StoreError) return invalid('storeUpdate', m.store_error_template_gone());
		throw e;
	}
}

export async function storeRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ stack: z.string().regex(STACK_NAME), removeData: z.enum(['on', 'off']) }).strict()
	);
	const row = p.data && getInstall(p.data.stack);
	if (!p.data || !row) return invalid('storeRemove', m.store_error_install_gone());
	const removeData = p.data.removeData === 'on';
	return guarded(
		event,
		AREA,
		'remove',
		row.stack,
		async () => ({ jobId: (await removeInstall(row, removeData)).id, name: row.name }),
		{ removeData }
	);
}

// ---- catalogs ----------------------------------------------------------------------------------

const sourceErrorText = (e: SourceError): string =>
	e.code === 'digest'
		? m.store_catalog_error_digest()
		: e.code === 'format'
			? m.store_catalog_error_format({ detail: e.message })
			: e.code === 'exists'
				? m.store_catalog_error_exists()
				: e.code === 'limit'
					? m.store_error_limit()
					: m.store_catalog_error_fetch({ detail: e.message });

export async function catalogAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({
				url: z
					.string()
					.trim()
					.max(500)
					.url()
					.refine((u) => u.startsWith('https://')),
				sha256: z
					.string()
					.trim()
					.regex(/^([0-9a-fA-F]{64})?$/)
			})
			.strict()
	);
	if (!p.data)
		return invalid('catalogAdd', m.error_form_invalid(), {
			...(p.fieldErrors.url ? { url: m.store_catalog_error_url() } : {}),
			...(p.fieldErrors.sha256 ? { sha256: m.store_catalog_error_sha() } : {})
		});
	const { url, sha256 } = p.data;
	try {
		const r = await addCatalog(url, sha256 || null);
		audit(
			event.locals.user!.username,
			`${AREA}.catalog.add`,
			r.row.name,
			{
				url,
				pinned: Boolean(sha256),
				templates: (JSON.parse(r.row.templates) as unknown[]).length
			},
			event.getClientAddress()
		);
		return { kind: 'catalogAdd', ok: true, name: r.row.name, skipped: r.skipped };
	} catch (e) {
		if (e instanceof SourceError) {
			const text = sourceErrorText(e);
			return invalid('catalogAdd', text, e.code === 'digest' ? { sha256: text } : { url: text });
		}
		throw e;
	}
}

const idForm = z.object({ id: z.string().uuid() }).strict();

export async function catalogRefreshAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, idForm);
	const row = p.data && getCatalog(p.data.id);
	if (!row) return invalid('catalogRefresh', m.store_catalog_error_gone());
	try {
		const r = await refreshCatalog(row);
		audit(
			event.locals.user!.username,
			`${AREA}.catalog.refresh`,
			row.name,
			r,
			event.getClientAddress()
		);
		return { kind: 'catalogRefresh', ok: true, name: row.name, ...r };
	} catch (e) {
		if (e instanceof SourceError) return invalid('catalogRefresh', sourceErrorText(e));
		throw e;
	}
}

export async function catalogRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, idForm);
	const row = p.data && getCatalog(p.data.id);
	if (!row) return invalid('catalogRemove', m.store_catalog_error_gone());
	return guarded(event, AREA, 'catalog.remove', row.name, () => {
		removeCatalog(row.id);
		return { name: row.name };
	});
}

// ---- own templates -----------------------------------------------------------------------------

export async function templateSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({
				previous: z.string().regex(STORE_ID).or(z.literal('')),
				app: z.string().max(64 * 1024),
				compose: z.string().max(64 * 1024)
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
	try {
		return await guarded(
			event,
			AREA,
			previous ? 'template.update' : 'template.create',
			parsed.data.id,
			() => {
				saveOwnTemplate(parsed.data, previous);
				return { id: parsed.data.id };
			},
			{ version: parsed.data.version }
		);
	} catch (e) {
		if (e instanceof SourceError) {
			const text = e.code === 'exists' ? m.store_template_error_exists() : m.store_error_limit();
			return invalid('templateSave', text, { app: text });
		}
		throw e;
	}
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
