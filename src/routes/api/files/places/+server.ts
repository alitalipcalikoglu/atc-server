import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { Place } from '#lib/files.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { listRemoteDisks } from '#lib/server/host/remote-disks.js';

/** GET /api/files/places — the disks a path picker starts from: this server, then every mounted one. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const [local, remote] = await Promise.all([
		agent
			.call('system.disks', {})
			.then((r) => r.disks)
			.catch(() => []),
		listRemoteDisks()
	]);
	const root = local.find((d) => d.mount === '/');
	const places: Place[] = [
		{
			name: null,
			path: '/',
			freeBytes: root?.availableBytes ?? null,
			reachable: true,
			readOnly: false
		},
		...local
			.filter((d) => d.mount !== '/' && !/^\/boot(\/|$)/.test(d.mount))
			.map((d) => ({
				name: d.mount.slice(d.mount.lastIndexOf('/') + 1),
				path: d.mount,
				freeBytes: d.availableBytes,
				reachable: true,
				readOnly: false
			})),
		...remote.map((d) => ({
			name: d.name,
			path: d.mount,
			freeBytes: d.availableBytes ?? null,
			reachable: d.state === 'connected',
			readOnly: d.readOnly
		}))
	];
	return json({ places } satisfies Replies['files/places']);
};
