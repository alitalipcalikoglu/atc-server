// The key an app or a site fetches its private repository with.
import type { AgentLike } from '#lib/server/agent/client.js';

/** Generates an ed25519 deploy key under <dir>/shared/.ssh as `user`; returns the public key line. */
export async function generateDeployKey(
	agent: AgentLike,
	user: string,
	dir: string
): Promise<string> {
	const keyPath = `${dir}/shared/.ssh/deploy_key`;
	const r = await agent.call(
		'job.runSteps',
		{
			lockKey: `${dir}:key`,
			user,
			cwd: dir,
			env: {},
			path: [],
			steps: [
				{
					name: 'keygen',
					cmd: 'ssh-keygen',
					args: ['-q', '-t', 'ed25519', '-N', '', '-C', `${user}@atc-server`, '-f', keyPath],
					okCodes: [0],
					timeoutMs: 30_000
				}
			],
			stopOnError: true,
			output: 'all'
		},
		{ timeoutMs: 60_000 }
	);
	if (!r.ok) throw new Error('ssh-keygen failed');
	return (await agent.call('fs.read', { path: `${keyPath}.pub`, maxBytes: 4096 })).content.trim();
}
