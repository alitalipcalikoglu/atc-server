// What the browser asks the panel about Docker: tags, volumes, a compose file.
import { track } from '#lib/loading.svelte.js';
import * as m from '#lib/paraglide/messages.js';

export type HubTag = { name: string; updatedAt: string | null };
/** Null when the tags could not be fetched (offline, unknown repository). */
export async function fetchImageTags(name: string): Promise<HubTag[] | null> {
	try {
		const res = await track(fetch(`/api/docker/tags?image=${encodeURIComponent(name)}`));
		if (!res.ok) return null;
		return ((await res.json()) as { tags: HubTag[] }).tags;
	} catch {
		return null;
	}
}

export type VolumeOption = { name: string; driver: string; inUse: boolean };
export async function fetchVolumes(): Promise<VolumeOption[] | null> {
	try {
		const res = await track(fetch('/api/docker/volumes'));
		if (!res.ok) return null;
		return ((await res.json()) as { volumes: VolumeOption[] }).volumes;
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
		// the browser's own words ("Failed to fetch") are in its language, not the panel's (review)
		return { ok: false, message: m.form_send_failed() };
	}
}

/** The compose text of a stack (GET /api/docker/stacks/:name/compose); null when it cannot be read. */
export async function fetchStackCompose(name: string): Promise<string | null> {
	try {
		const res = await track(fetch(`/api/docker/stacks/${encodeURIComponent(name)}/compose`));
		if (!res.ok) return null;
		const body = (await res.json()) as { compose?: unknown };
		return typeof body.compose === 'string' ? body.compose : null;
	} catch {
		return null;
	}
}
