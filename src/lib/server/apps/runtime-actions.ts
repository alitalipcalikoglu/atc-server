// The Node.js and PHP versions of the server: found, installed and removed.
import * as m from '#lib/paraglide/messages.js';
import { type AppOutcome, guarded, invalid } from '#lib/server/apps/action-outcome.js';
import {
	installRuntime,
	listRuntimes,
	removeRuntime,
	resolveRuntime,
	runningOn,
	runningOnPhp
} from '#lib/server/apps/app-runtime.js';
import { installPhp, phpVersionOf, removePhp } from '#lib/server/apps/php-runtimes.js';
import { listApps } from '#lib/server/apps/apps.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { audit } from '#lib/server/platform/audit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { PHP_VERSION_IDS } from '#lib/shared/php.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

const versionSchema = z.string().regex(/^v\d+\.\d+\.\d+$/);
const rangeSchema = z
	.string()
	.trim()
	.regex(/^v?\d{1,3}(\.(\d{1,3}|x)){0,2}$/);

export async function resolveRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ range: rangeSchema }).strict());
	if (!parsed.data) {
		const message = m.apps_runtime_error_range();
		return { kind: 'resolve', ok: false, error: message, fieldErrors: { range: message } };
	}
	try {
		const { version, lts } = await resolveRuntime(parsed.data.range);
		if (!version) {
			const message = m.apps_runtime_error_none({ range: parsed.data.range });
			return { kind: 'resolve', ok: false, error: message, fieldErrors: { range: message } };
		}
		const installed = (await listRuntimes()).some((r) => r.version === version);
		return { kind: 'resolve', ok: true, version, lts, installed };
	} catch (err) {
		return { kind: 'resolve', ok: false, error: errText(err) };
	}
}

export async function installRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ version: versionSchema }).strict());
	if (!parsed.data) return invalid('install');
	const actor = signedIn(event).username;
	try {
		const job = installRuntime(parsed.data.version);
		audit(
			actor,
			'apps.runtime.install',
			parsed.data.version,
			{ job: job.id },
			event.getClientAddress()
		);
		return { kind: 'install', ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return {
				kind: 'install',
				ok: false,
				error: m.apps_runtime_install_running(),
				reason: 'conflict'
			};
		return { kind: 'install', ok: false, error: errText(err) };
	}
}

export async function removeRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ version: versionSchema }).strict());
	if (!parsed.data) return invalid('remove');
	const { version } = parsed.data;
	const using = listApps().filter((a) => a.nodeVersion === version);
	if (using.length > 0)
		return { kind: 'remove', ok: false, error: m.apps_runtime_in_use({ count: using.length }) };
	return guarded(event, 'runtime.remove', version, async () => {
		// what runs on it now counts as well: a record changed without a restart is not a free version
		const names = await runningOn(version);
		if (names.length > 0)
			throw new Error(m.apps_runtime_running({ count: names.length, names: names.join(', ') }));
		await removeRuntime(version);
	});
}

const phpSchema = z.object({ version: z.enum(PHP_VERSION_IDS) }).strict();

/** Both change the packages of the system: a job whose lines are followed. */
async function phpAction(
	event: RequestEvent,
	kind: 'phpInstall' | 'phpRemove'
): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, phpSchema);
	if (!parsed.data) return invalid(kind);
	const { version } = parsed.data;
	const install = kind === 'phpInstall';
	if (!install) {
		const count = listApps().filter((a) => phpVersionOf(a) === version).length;
		if (count) return { kind, ok: false, error: m.apps_runtime_in_use({ count }) };
	}
	try {
		// one whose version was changed and that was not started again still runs the old one
		const names = install ? [] : await runningOnPhp(version);
		if (names.length)
			return {
				kind,
				ok: false,
				error: m.apps_runtime_running({ count: names.length, names: names.join(', ') })
			};
		const job = (install ? installPhp : removePhp)(version);
		audit(
			signedIn(event).username,
			install ? 'apps.php.install' : 'apps.php.remove',
			version,
			{ job: job.id },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: m.apps_php_running(), reason: 'conflict' };
		return { kind, ok: false, error: errText(err) };
	}
}
export const installPhpAction = (event: RequestEvent) => phpAction(event, 'phpInstall');
export const removePhpAction = (event: RequestEvent) => phpAction(event, 'phpRemove');
