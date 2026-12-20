import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/audit.js';
import { newDockerName } from '#lib/shared/agent/ops.js';
import { createVolume, listVolumes } from '#lib/server/docker.js';
import * as m from '#lib/paraglide/messages.js';
import type { RequestHandler } from './$types';

/** GET /api/docker/volumes — the named volumes, for the volume picker of the container form. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	try {
		const volumes = await listVolumes();
		return json({
			volumes: volumes.map((v) => ({ name: v.name, driver: v.driver, inUse: v.inUse }))
		});
	} catch (e) {
		error(502, { message: e instanceof Error ? e.message : 'volumes failed' });
	}
};

const body = z.object({ name: z.string().trim().max(255) }).strict();

/** POST /api/docker/volumes {name} — creates an empty named volume (audited like the form action). */
export const POST: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = body.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success || !newDockerName.safeParse(parsed.data.name).success)
		error(400, { message: m.docker_error_name() });
	const { name } = parsed.data;
	if ((await listVolumes().catch(() => [])).some((v) => v.name === name))
		error(409, { message: m.docker_error_volume_taken() });
	try {
		await createVolume(name);
	} catch (e) {
		error(502, {
			message: m.docker_error_volume_create({ error: e instanceof Error ? e.message : String(e) })
		});
	}
	audit(
		event.locals.user!.username,
		'docker.volume.create',
		name,
		undefined,
		event.getClientAddress()
	);
	return json({ ok: true, name });
};
