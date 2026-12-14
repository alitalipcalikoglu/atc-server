// Form-action bodies of /docker and /docker/[id]: parse, run through the docker adapter, audit.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import {
	containerAction,
	dockerStatus,
	installDocker,
	listContainers,
	listImages,
	listVolumes,
	prune,
	pullImage,
	removeImage,
	removeVolume
} from '#lib/server/docker.js';
import { parseForm } from '#lib/server/forms.js';
import { imageInUse, IMAGE_REF, PRUNE_KINDS } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'docker';
/** E2E seam: this cookie makes the fake engine look "not installed" for one browser only. */
export const FAKE_OFF_COOKIE = 'atc_e2e_docker';

const containerRef = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const imageRef = z.string().trim().regex(IMAGE_REF);

/** The engine status; under the fake engine the E2E cookie can switch it to "not installed". */
export async function statusFor(event: Pick<RequestEvent, 'cookies'>) {
	const status = await dockerStatus();
	if (process.env.ATC_E2E_FAKE_STATS === '1' && event.cookies.get(FAKE_OFF_COOKIE) === 'off')
		return { ...status, installed: false, running: false, version: null, apiVersion: null };
	return status;
}

export function installAction(event: RequestEvent): Outcome {
	requireSudo(event);
	const outcome = startAudited(
		event,
		AREA,
		'install',
		'docker',
		installDocker,
		m.docker_error_install_running()
	);
	if (outcome.ok) event.cookies.delete(FAKE_OFF_COOKIE, { path: '/' });
	return outcome;
}

export async function containerActionAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: containerRef, action: z.enum(['start', 'stop', 'restart', 'remove']) }).strict()
	);
	if (!parsed.data) return invalid('container', m.docker_error_invalid());
	const { id, action } = parsed.data;
	const row = (await listContainers(true).catch(() => [])).find(
		(c) => c.id === id || c.name === id
	);
	if (!row) return invalid(action, m.docker_error_not_found());
	// a managed database container is removed with its database, never on its own
	if (action === 'remove' && row.managed)
		return invalid(action, m.docker_error_managed({ name: row.name }));
	return guarded(
		event,
		AREA,
		`container.${action}`,
		row.name,
		async () => {
			await containerAction(row.id, action);
			return { name: row.name };
		},
		{ id: row.id }
	).then((o) => ({ ...o, kind: action }));
}

export async function pullAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ image: imageRef }).strict());
	if (!parsed.data)
		return invalid('pull', m.docker_error_invalid(), { image: m.docker_error_image() });
	const { image } = parsed.data;
	return startAudited(
		event,
		AREA,
		'image.pull',
		image,
		() => pullImage(image),
		m.docker_error_pull_running(),
		{ image }
	);
}

export async function removeImageAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: imageRef }).strict());
	if (!parsed.data) return invalid('removeImage', m.docker_error_invalid());
	const { id } = parsed.data;
	const [images, containers] = await Promise.all([listImages(), listContainers(true)]).catch(
		() => [[], []] as const
	);
	const image = images.find((i) => i.id === id);
	if (!image) return invalid('removeImage', m.docker_error_not_found());
	if (imageInUse(image, containers)) return invalid('removeImage', m.docker_error_image_in_use());
	return guarded(event, AREA, 'image.remove', image.tags[0] ?? image.id, async () => {
		await removeImage(image.id);
		return { name: image.tags[0] ?? image.id };
	});
}

export async function removeVolumeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/) }).strict()
	);
	if (!parsed.data) return invalid('removeVolume', m.docker_error_invalid());
	const { name } = parsed.data;
	const volume = (await listVolumes().catch(() => [])).find((v) => v.name === name);
	if (!volume) return invalid('removeVolume', m.docker_error_not_found());
	if (volume.inUse) return invalid('removeVolume', m.docker_error_volume_in_use());
	return guarded(event, AREA, 'volume.remove', name, async () => {
		await removeVolume(name);
		return { name };
	});
}

export async function pruneAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ what: z.enum(PRUNE_KINDS) }).strict());
	if (!parsed.data)
		return invalid('prune', m.docker_error_invalid(), { what: m.docker_error_invalid() });
	const { what } = parsed.data;
	return guarded(event, AREA, 'prune', what, async () => {
		const r = await prune(what);
		return { what, reclaimedBytes: r.reclaimedBytes, deleted: r.deleted };
	});
}
