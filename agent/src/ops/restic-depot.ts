// Asks a backup server (restic's rest-server) whether it refuses to delete. It is asked for real, for
// a file that cannot be there: a server that takes only new files says no before it looks for it.
// That it says so in its settings would prove nothing.
import { randomBytes } from 'node:crypto';
import type { ResticRepo } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { currentSignal } from '../cancel.ts';
import { fetchOut } from '../fetch-out.ts';

type Depot = Extract<ResticRepo, { kind: 'rest' }>;

/** True: old backups cannot be deleted from here. Throws when the server cannot be used at all. */
export async function refusesDeleting(
	repo: Depot,
	doFetch: typeof fetch = fetch
): Promise<boolean> {
	const { host } = new URL(repo.url);
	const remove = async (kind: 'data' | 'locks'): Promise<number> => {
		const asked = currentSignal();
		const limit = AbortSignal.timeout(20_000);
		const res = await fetchOut(
			`${repo.url}/${kind}/${randomBytes(32).toString('hex')}`,
			{
				method: 'DELETE',
				redirect: 'manual',
				headers: {
					authorization: `Basic ${Buffer.from(`${repo.user}:${repo.secret}`).toString('base64')}`
				},
				signal: asked ? AbortSignal.any([asked, limit]) : limit
			},
			doFetch
		);
		await res.body?.cancel();
		if (res.status === 401)
			throw new AgentError('forbidden', `${host}: the backup server refused the user or password`);
		return res.status;
	};
	// a lock has to go away again after every backup. Where that is refused too, something in front of
	// the server (a firewall for websites) stops every deletion, and no backup would work
	const lock = await remove('locks');
	if (lock !== 200 && lock !== 404)
		throw new AgentError('conflict', `${host} is no backup server of restic (answer ${lock})`);
	return (await remove('data')) === 403;
}
