// Where the files of a static site come from, how they are built, and the way back to a release.
import { deployedRelease } from '#lib/server/apps/deploy-records.js';
import { agent } from '#lib/server/agent/client.js';
import { leaveRepository } from '#lib/server/apps/deploy-hooks.js';
import {
	cleanFolder,
	folderField,
	readSource,
	replaceSource,
	sourceForm
} from '#lib/server/apps/source-input.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { removeMirror, siteMirrorId } from '#lib/server/git/git-access.js';
import { auditBy, guarded, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { ownStaticSite as ownSite, startSiteDeploy } from '#lib/server/sites/site-actions.js';
import { setSiteBuild, type SiteBuild, siteBuildSchema } from '#lib/server/sites/site-build.js';
import {
	ensureSiteDeployKey,
	setSiteSource,
	siteDir,
	siteSource
} from '#lib/server/sites/site-deploy.js';
import { getSite } from '#lib/server/sites/sites.js';
import { parseEnv } from '#lib/env-text.js';
import * as m from '#lib/paraglide/messages.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

const buildForm = z
	.object({
		on: z.enum(['0', '1']),
		commands: z.string().max(4000).default(''),
		output: z.string().max(200).default(''),
		rootDir: z.string().max(200).default(''),
		nodeVersion: z.string().max(20).default(''),
		env: z.string().max(100_000).default('')
	})
	.strict();

export async function siteSourceAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownSite(event.params.id);
	const parsed = await parseForm(event.request, sourceForm.extend({ folder: folderField }));
	const read = parsed.data ? readSource(parsed.data) : null;
	if (!read?.ok) {
		return {
			kind: 'source',
			ok: false,
			error: m.sites_error_invalid(),
			fieldErrors: read?.fieldErrors ?? { folder: m.apps_error_folder() }
		};
	}
	const { source } = read;
	let next = source;
	const work = async () => {
		const before = siteSource(row);
		next = replaceSource(before, source, parsed.data?.sourceKind);
		// a webhook the panel added to the old repository and the old mirror go with it
		let warning: string | null = null;
		if (before?.kind === 'git' && before.url !== next.url) {
			warning = await leaveRepository('site', row.id, before);
			if (before.accountId) await removeMirror(siteMirrorId(row.id), agent);
		}
		const folder = parsed.data?.folder;
		setSiteSource(row.id, { ...next, folder: folder || undefined });
		if (!next.accountId) await ensureSiteDeployKey(getSite(row.id)!);
		return warning ? { warning } : {};
	};
	const detail = () => ({ url: next.url, branch: next.branch });
	return guarded(event, 'site', 'source', row.id, work, detail);
}

export async function siteBuildAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownSite(event.params.id);
	const parsed = await parseForm(event.request, buildForm);
	const fail = (fieldErrors: Record<string, string>): Outcome => ({
		kind: 'build',
		ok: false,
		error: m.sites_error_invalid(),
		fieldErrors
	});
	if (!parsed.data) return fail({});
	const { on, env, nodeVersion, ...rest } = parsed.data;
	let build: SiteBuild | null = null;
	if (on === '1') {
		const read = parseEnv(env);
		if (read.badLines.length)
			return fail({ env: m.sites_error_build_env({ lines: read.badLines.join(', ') }) });
		const checked = siteBuildSchema.safeParse({
			...rest,
			rootDir: cleanFolder(rest.rootDir),
			output: cleanFolder(rest.output),
			nodeVersion: nodeVersion || null,
			env: read.env
		});
		if (!checked.success)
			return fail(
				Object.fromEntries(
					checked.error.issues.map((i) => [
						String(i.path[0]),
						i.path[0] === 'commands' ? m.sites_error_build_commands() : m.apps_error_folder()
					])
				)
			);
		build = checked.data;
	}
	setSiteBuild(row.id, build);
	// the variables stay out of the log: they can hold a key
	auditBy(
		event,
		'site.build',
		row.id,
		build ? { output: build.output, commands: build.commands } : { on: false }
	);
	return { kind: 'build', ok: true };
}

export async function siteRollbackAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownSite(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ releaseDir: z.string().max(500) }).strict()
	);
	// only a release this site deployed successfully can be switched back to
	const known =
		parsed.data && deployedRelease('site', row.id, siteDir(row.id), parsed.data.releaseDir);
	if (!known) return { kind: 'rollback', ok: false, error: m.sites_error_invalid() };
	return startSiteDeploy(event, 'rollback', known);
}
