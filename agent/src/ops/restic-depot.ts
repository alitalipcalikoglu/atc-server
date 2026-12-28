// Asks a backup server (restic's rest-server) whether it refuses to delete. It is asked for real, for
// a file that cannot be there: a server that takes only new files says no before it looks for it.
// That it says so in its settings would prove nothing.
import { randomBytes } from 'node:crypto';
import type { ResticRepo } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { currentSignal } from '../cancel.ts';
import { fetchOut } from '../fetch-out.ts';

type Depot = Extract<ResticRepo, { kind: 'rest' }>;

/** What a backup is made of: the loss of any of them is the loss of backups. */
const KEPT = ['data', 'index', 'snapshots', 'keys'] as const;

/**
 * True: old backups cannot be deleted or replaced from here. Throws when the server cannot be used at
 * all. `config` is never asked to be deleted: a server that does so would lose the repository. It
 * is sent again as it is instead, which one that lets nothing be replaced refuses as well.
 */
export async function refusesDeleting(
	repo: Depot,
	doFetch: typeof fetch = fetch
): Promise<boolean> {
	const { host } = new URL(repo.url);
	const ask = async (
		method: 'DELETE' | 'GET' | 'POST',
		path: string,
		body?: ArrayBuffer
	): Promise<{ status: number; body: ArrayBuffer }> => {
		const asked = currentSignal();
		const limit = AbortSignal.timeout(20_000);
		const res = await fetchOut(
			`${repo.url}/${path}`,
			{
				method,
				redirect: 'manual',
				body,
				headers: {
					authorization: `Basic ${Buffer.from(`${repo.user}:${repo.secret}`).toString('base64')}`
				},
				signal: asked ? AbortSignal.any([asked, limit]) : limit
			},
			doFetch
		);
		if (res.status === 401)
			throw new AgentError('forbidden', `${host}: the backup server refused the user or password`);
		return { status: res.status, body: await boundedBody(res) };
	};
	const remove = async (kind: (typeof KEPT)[number] | 'locks'): Promise<number> =>
		(await ask('DELETE', `${kind}/${randomBytes(32).toString('hex')}`)).status;
	// a lock has to go away again after every backup. Where that is refused too, something in front of
	// the server (a firewall for websites) stops every deletion, and no backup would work
	const lock = await remove('locks');
	if (lock !== 200 && lock !== 404)
		throw new AgentError('conflict', `${host} is no backup server of restic (answer ${lock})`);
	for (const kind of KEPT) if ((await remove(kind)) !== 403) return false;
	const config = await ask('GET', 'config');
	// no repository there yet: asked again before every backup
	if (config.status !== 200) return true;
	return (await ask('POST', 'config', config.body)).status === 403;
}

/** The `config` of a repository has a few hundred bytes; nothing longer is read. */
async function boundedBody(res: Response): Promise<ArrayBuffer> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of (res.body ?? []) as AsyncIterable<Uint8Array>) {
		size += part.length;
		if (size > 64 * 1024) throw new AgentError('conflict', 'the answer is no config of restic');
		parts.push(part);
	}
	return new Uint8Array(Buffer.concat(parts)).buffer;
}
