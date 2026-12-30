// What the page of an app built from a Dockerfile, and the window that makes one, send.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { parseEnv } from '#lib/env-text.js';
import { textareaLines } from '#lib/docker.js';
import { agent } from '#lib/server/agent/client.js';
import { deployJobKind, startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { leaveRepository } from '#lib/server/apps/deploy-hooks.js';
import { deployKeyOf } from '#lib/server/apps/deploy-key.js';
import { listDeploySummaries } from '#lib/server/apps/deploy-records.js';
import {
	cleanFolder,
	readSource,
	replaceSource,
	sourceForm
} from '#lib/server/apps/source-input.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { networkNames } from '#lib/server/docker/docker.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { dropStack, getStack } from '#lib/server/docker/stacks.js';
import { removeMirror } from '#lib/server/git/git-access.js';
import {
	freeName,
	getImageApp,
	type GitSource,
	imageSettings,
	type ImageAppRow,
	imageSource,
	type ImageSettings,
	insertImageApp,
	mirrorId,
	prepareHome,
	saveSettings,
	saveSource,
	settingsSchema
} from '#lib/server/images/image-apps.js';
import { imageOf, keptImages } from '#lib/server/images/image-releases.js';
import { guarded, invalid, type Outcome, startAudited } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { goneTo } from '#lib/server/platform/gone.js';
import { needHeavyPlace } from '#lib/server/platform/heavy-jobs.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import { PANEL_NETWORK } from '#lib/shared/compose-risk.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'image';

/** The app of the page; one that is gone leads back to the list. */
export function ownImage(event: Pick<RequestEvent, 'params'>): ImageAppRow {
	const row = getImageApp(event.params.name ?? '');
	if (!row) goneTo('/docker?tab=stacks');
	return row;
}

const fieldText: Record<string, () => string> = {
	folder: m.apps_error_folder,
	dockerfile: m.images_error_dockerfile,
	port: m.images_error_port,
	env: m.images_error_env,
	volumes: m.images_error_volumes,
	networks: m.docker_error_invalid,
	memoryMb: m.images_error_memory,
	healthPath: m.images_error_health
};
type Checked =
	{ ok: true; settings: ImageSettings } | { ok: false; errors: Record<string, string> };
function checked(raw: unknown): Checked {
	const r = settingsSchema.safeParse(raw);
	if (r.success) return { ok: true, settings: r.data };
	const keys = [...new Set(r.error.issues.map((i) => String(i.path[0])))];
	return {
		ok: false,
		errors: Object.fromEntries(keys.map((k) => [k, (fieldText[k] ?? m.docker_error_invalid)()]))
	};
}

/** The panel makes a key for a repository that is reached by its own address. */
async function withKey(name: string, source: GitSource): Promise<GitSource> {
	if (source.accountId || source.publicKey) return source;
	const account = await prepareHome(name, agent);
	return { ...source, publicKey: await deployKeyOf(agent, account.name, account.home) };
}

const createForm = sourceForm.extend({
	name: z.string().trim().max(100),
	folder: z.string().max(200).default(''),
	dockerfile: z.string().trim().max(200).default(''),
	port: z.string().trim().max(10)
});

/** Makes the app; its first deploy starts at once unless its key has to be added to the repository. */
export async function createImageAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'createImage';
	const parsed = await parseForm(event.request, createForm);
	if (!parsed.data) return invalid(kind, m.docker_error_invalid());
	const { name, folder, dockerfile, port, ...from } = parsed.data;
	const read = readSource(from);
	const nets = await networkNames().catch((): string[] => []);
	const settings = checked({
		folder: cleanFolder(folder),
		dockerfile: cleanFolder(dockerfile) || undefined,
		port,
		// the databases of the panel are reached by their names there
		networks: nets.includes(PANEL_NETWORK) ? [PANEL_NETWORK] : []
	});
	const nameError =
		name === MAIL_STACK
			? m.docker_stack_error_mail()
			: freeName(name)
				? null
				: m.images_error_name();
	if (nameError || !read.ok || !settings.ok)
		return invalid(kind, m.docker_error_invalid(), {
			...(nameError ? { name: nameError } : {}),
			...(read.ok ? {} : read.fieldErrors),
			...(settings.ok ? {} : settings.errors)
		});
	const { source } = read;
	const noDocker = await needsDocker(kind, undefined, m.images_error_docker());
	if (noDocker) return noDocker;
	const direct = source.accountId !== undefined || source.url.startsWith('https://');
	const made = await guarded(event, AREA, kind, name, async () => {
		if (direct) needHeavyPlace(deployJobKind('stack', name));
		insertImageApp(name, source, settings.settings);
		try {
			saveSource(name, await withKey(name, source));
		} catch (e) {
			await dropStack(getStack(name));
			throw e;
		}
		return { name };
	});
	if (!made.ok || !direct) return made;
	const started = deployNow(event, name, 'git');
	return started.ok ? { ...made, jobId: started.jobId } : made;
}

const deployNow = (
	event: RequestEvent,
	name: string,
	kind: 'git' | 'rollback',
	releaseDir?: string
): Outcome =>
	startAudited(
		event,
		AREA,
		kind === 'git' ? 'deploy' : 'rollback',
		name,
		() =>
			startDeploy('stack', name, { kind, actor: event.locals.user?.username ?? '', releaseDir }),
		m.docker_stack_error_running()
	);

export function deployImageAction(event: RequestEvent): Outcome {
	requireSudo(event);
	return deployNow(event, ownImage(event).stack, 'git');
}

export async function rollbackImageAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const { stack } = ownImage(event);
	const parsed = await parseForm(
		event.request,
		z.object({ releaseDir: z.string().max(500) }).strict()
	);
	const known = parsed.data
		? listDeploySummaries(stack, 50, undefined, 'stack').find(
				(d) => d.status === 'ok' && d.releaseDir === parsed.data.releaseDir
			)?.releaseDir
		: undefined;
	if (!known) return invalid('rollback', m.docker_error_invalid());
	if (!(await keptImages(stack)).includes(imageOf(stack, known)))
		return invalid('rollback', m.images_error_image_gone());
	return deployNow(event, stack, 'rollback', known);
}

export async function sourceImageAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownImage(event);
	const parsed = await parseForm(event.request, sourceForm);
	const read = parsed.data ? readSource(parsed.data) : null;
	if (!read?.ok) return invalid('source', m.sites_error_invalid(), read?.fieldErrors ?? {});
	return guarded(event, AREA, 'source', row.stack, async () => {
		const before = imageSource(row);
		const next = replaceSource(before, read.source, parsed.data?.sourceKind);
		let warning: string | null = null;
		if (before.url !== next.url) {
			warning = await leaveRepository('stack', row.stack, before);
			if (before.accountId) await removeMirror(mirrorId(row.stack), agent);
		}
		saveSource(row.stack, await withKey(row.stack, next));
		return warning ? { warning } : {};
	});
}

const settingsForm = z
	.object({
		folder: z.string().max(200).default(''),
		dockerfile: z.string().trim().max(200).default(''),
		port: z.string().trim().max(10),
		env: z.string().max(200_000).default(''),
		volumes: z.string().max(5000).default(''),
		networks: z.string().max(4000).default(''),
		memoryMb: z.string().trim().max(10).default(''),
		healthPath: z.string().trim().max(300).default(''),
		saveImage: z.enum(['true', 'false']).default('false')
	})
	.strict();

/** Saved now, in force with the next deploy: the container that runs is not touched. */
export async function settingsImageAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownImage(event);
	const parsed = await parseForm(event.request, settingsForm);
	if (!parsed.data) return invalid('settings', m.docker_error_invalid());
	const { env, volumes, memoryMb, folder, dockerfile, networks, ...rest } = parsed.data;
	const vars = parseEnv(env);
	if (vars.badLines.length)
		return invalid('settings', m.docker_error_invalid(), {
			env: m.sites_error_build_env({ lines: vars.badLines.join(', ') })
		});
	const next = checked({
		...rest,
		folder: cleanFolder(folder),
		dockerfile: cleanFolder(dockerfile) || undefined,
		env: vars.env,
		networks: networks.split(',').filter(Boolean),
		volumes: [...new Set(textareaLines(volumes).map((v) => v.replace(/\/+$/, '')))],
		memoryMb: memoryMb === '' ? null : Number(memoryMb),
		saveImage: rest.saveImage === 'true'
	});
	if (!next.ok) return invalid('settings', m.docker_error_invalid(), next.errors);
	return guarded(event, AREA, 'settings', row.stack, () => {
		saveSettings(row.stack, next.settings);
	});
}

/** What the settings form shows. */
export function settingsView(row: ImageAppRow) {
	const { env, volumes, memoryMb, ...rest } = imageSettings(row);
	return {
		...rest,
		env,
		volumes: volumes.join('\n'),
		memoryMb: memoryMb === null ? '' : String(memoryMb)
	};
}
