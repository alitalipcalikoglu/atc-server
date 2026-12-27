// Form-action bodies of the Updates tab in Settings: parse, check the preconditions, run through the
// update service, audit. Every mutation needs sudo mode; the token never reaches the audit log.
import { errMessage } from '#lib/shared/error-message.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import {
	checkForUpdate,
	clearLastUpdate,
	getSource,
	isNewer,
	listReleases,
	removeRelease,
	setSource,
	startUpdate,
	switchRelease
} from '#lib/server/panel/updates.js';
import { afterRunningWork, beginUpdate, runningWork } from '#lib/server/panel/update-wait.js';
import { renewPm2 } from '#lib/server/apps/pm2-renew.js';
import { checkErrorText } from '#lib/update-labels.js';
import { REPO_RE, SOURCE_FLAGS } from '#lib/updates.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'update';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const emptyForm = z.object({}).strict();
/** Whether to wait for running work: said only by a window that listed some. */
const wait = z
	.enum(['1', '0'])
	.default('1')
	.transform((v) => v === '1');
const startForm = z.object({ tag: z.string().min(1).max(100), wait }).strict();
const releaseForm = z.object({ path: z.string().min(1).max(500) }).strict();
const switchForm = releaseForm.extend({ wait });
/** Starts it now, or as a job once what runs is over. */
async function startOrWait(
	waits: boolean,
	version: string,
	start: () => Promise<{ id: string }>
): Promise<Record<string, unknown>> {
	if (waits && runningWork().length > 0) return { jobId: afterRunningWork(start).id, version };
	return { updateId: (await beginUpdate(start)).id, version };
}
const flagForm = z.object({ flag: z.enum(SOURCE_FLAGS), value: bool }).strict();
const sourceForm = () =>
	z
		.object({
			repo: z.string().trim().max(140).regex(REPO_RE, m.selfupdate_error_repo()),
			token: z.string().max(500).default('')
		})
		.strict();

type Event = RequestEvent;

/** Looks at the form first; a malformed one never reaches the update service. */
async function parsed<S extends z.ZodType>(
	event: Event,
	kind: string,
	schema: S
): Promise<{ data: z.output<S> } | { out: Outcome }> {
	const p = await parseForm(event.request, schema);
	if (p.data) return { data: p.data };
	return { out: invalid(kind, m.error_form_invalid(), p.fieldErrors) };
}

export async function checkAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'check', emptyForm);
	if ('out' in p) return p.out;
	return guarded(event, AREA, 'check', 'panel', async () => {
		try {
			const r = await checkForUpdate({ force: true });
			return {
				available: r.updateAvailable,
				version: r.latest?.version ?? null,
				found: r.latest !== null
			};
		} catch (err) {
			throw new Error(checkErrorText(errMessage(err)), {
				cause: err
			});
		}
	});
}

export async function startAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'start', startForm);
	if ('out' in p) return p.out;
	const { tag } = p.data;
	return guarded(
		event,
		AREA,
		'start',
		tag,
		async () => {
			// the release comes from the cached check, never from the form: only the tag confirms it
			const r = await checkForUpdate();
			if (!r.latest || r.latest.tag !== tag || !isNewer(r.latest.version))
				throw new Error(m.selfupdate_error_stale());
			const { latest } = r;
			return startOrWait(p.data.wait, latest.version, () => startUpdate(latest));
		},
		{ tag, wait: p.data.wait }
	);
}

export async function switchAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'switch', switchForm);
	if ('out' in p) return p.out;
	const { path } = p.data;
	return guarded(
		event,
		AREA,
		'switch',
		path,
		async () => {
			// only an installed, non-active release can be switched to
			const { current, releases } = await listReleases();
			const target = releases.find((r) => r.path === path);
			if (!target || path === current) throw new Error(m.selfupdate_error_release_gone());
			return startOrWait(p.data.wait, target.version, () => switchRelease(path));
		},
		{ path, wait: p.data.wait }
	);
}

export async function removeReleaseAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'removeRelease', releaseForm);
	if ('out' in p) return p.out;
	const { path } = p.data;
	return guarded(
		event,
		AREA,
		'release.remove',
		path,
		async () => {
			const { current, releases } = await listReleases();
			const target = releases.find((r) => r.path === path);
			if (!target) throw new Error(m.selfupdate_error_release_gone());
			if (path === current) throw new Error(m.selfupdate_error_release_active());
			await removeRelease(path);
			return { version: target.version };
		},
		{ path }
	);
}

export async function renewPm2Action(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'pm2', emptyForm);
	if ('out' in p) return p.out;
	return startAudited(event, AREA, 'pm2', 'pm2', () => renewPm2(), m.selfupdate_pm2_renew_busy());
}

export async function clearAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'clear', emptyForm);
	if ('out' in p) return p.out;
	return guarded(event, AREA, 'clear', 'panel', () => {
		clearLastUpdate();
	});
}

export async function saveSourceAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, sourceForm());
	if (!p.data) return invalid('source', m.error_form_invalid(), p.fieldErrors);
	const { repo, token } = p.data;
	return guarded(
		event,
		AREA,
		'source',
		repo,
		() => {
			const cur = getSource();
			setSource({
				repo,
				token,
				includePrerelease: cur.includePrerelease,
				autoCheck: cur.autoCheck
			});
		},
		{ repo, tokenChanged: token !== '' }
	);
}

/** Forgets the stored GitHub token; the repository and flags stay as they are. */
export async function clearTokenAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'token', emptyForm);
	if ('out' in p) return p.out;
	return guarded(event, AREA, 'token.clear', getSource().repo, () => {
		const cur = getSource();
		setSource({
			repo: cur.repo,
			token: null,
			includePrerelease: cur.includePrerelease,
			autoCheck: cur.autoCheck
		});
	});
}

export async function sourceFlagAction(event: Event): Promise<Outcome> {
	requireSudo(event);
	const p = await parsed(event, 'flag', flagForm);
	if ('out' in p) return p.out;
	const { flag, value } = p.data;
	return guarded(
		event,
		AREA,
		'flag',
		flag,
		() => {
			const cur = getSource();
			setSource({
				repo: cur.repo,
				includePrerelease: cur.includePrerelease,
				autoCheck: cur.autoCheck,
				[flag]: value
			});
		},
		{ flag, value }
	);
}
