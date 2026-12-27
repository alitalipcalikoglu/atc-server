// What the browser asks the panel about Docker: tags, volumes, a compose file.
import type { Replies } from '#lib/api-replies.js';
import type { ImageInfoResult } from '#lib/docker-image.js';
import { getJson, ReplyError } from '#lib/get-json.js';
import type { HubTag, VolumeOption } from '#lib/docker.js';
import { track } from '#lib/loading.svelte.js';
import * as m from '#lib/paraglide/messages.js';

/** Null when the tags could not be fetched (offline, unknown repository). */
export async function fetchImageTags(name: string): Promise<HubTag[] | null> {
	try {
		const url = `/api/docker/tags?image=${encodeURIComponent(name)}`;
		return (await getJson<Replies['docker/tags']>(url)).tags;
	} catch {
		return null;
	}
}

export async function fetchVolumes(): Promise<VolumeOption[] | null> {
	try {
		return (await getJson<Replies['docker/volumes']>('/api/docker/volumes')).volumes;
	} catch {
		return null;
	}
}

/** Creates a named volume; the message is the server's reason when it refused. */
export async function requestVolume(
	name: string
): Promise<{ ok: true } | { ok: false; message: string }> {
	try {
		const res = await track(
			fetch('/api/docker/volumes', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name })
			})
		);
		if (res.ok) return { ok: true };
		const body = (await res.json().catch(() => ({}))) as { message?: string };
		return { ok: false, message: body.message ?? m.form_failed() };
	} catch {
		// the browser's own words ("Failed to fetch") are in its language, not the panel's
		return { ok: false, message: m.form_send_failed() };
	}
}

/** The compose text of a stack (GET /api/docker/stacks/:name/compose); null when it cannot be read. */
export async function fetchStackCompose(name: string): Promise<string | null> {
	try {
		const url = `/api/docker/stacks/${encodeURIComponent(name)}/compose`;
		return (await getJson<Replies['docker/stack-compose']>(url)).compose;
	} catch {
		return null;
	}
}

/** What a stack keeps in its folder (GET /api/docker/stacks/:name/data); null when not known. */
export async function fetchStackData(name: string): Promise<string[] | null> {
	try {
		const url = `/api/docker/stacks/${encodeURIComponent(name)}/data`;
		return (await getJson<Replies['docker/stack-data']>(url)).names;
	} catch {
		return null;
	}
}

/** What an image needs here; a missing image is told from a registry that did not answer. */
export async function fetchImageInfo(image: string): Promise<ImageInfoResult> {
	try {
		const url = `/api/docker/image-config?image=${encodeURIComponent(image)}`;
		return { ok: true, info: await getJson<Replies['docker/image-config']>(url) };
	} catch (e) {
		const missing = e instanceof ReplyError && e.status === 404;
		return { ok: false, reason: missing ? 'not_found' : 'failed' };
	}
}
