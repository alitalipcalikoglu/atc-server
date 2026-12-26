// The whole made-up server of the browser tests as an agent, for a unit test that puts it in the place
// of the client: the stand-ins of this process, and those of the socket without the socket.
import { FsFail } from '../../../../e2e/fake-fs.js';
import { answerOp } from '../../../../e2e/fake-ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { agentHooks } from './hooks.js';
import { checked } from './checked.js';
import type { AgentLike } from './client.js';
import { standInFor } from './stand-ins.js';

const onSocket: AgentLike = checked({
	call(op, params, opts) {
		try {
			const answer = answerOp(op, params, opts?.onEvent ?? (() => undefined));
			if (answer === null) throw new AgentError('unknown_op', `no stand-in for ${op}`);
			return Promise.resolve(answer as never);
		} catch (e) {
			return Promise.reject(e instanceof FsFail ? new AgentError(e.code, e.message) : (e as Error));
		}
	}
});

export const standInAgent: AgentLike = {
	async call(op, params, opts) {
		const answer = await ((await standInFor(op)) ?? onSocket).call(op, params, opts);
		// as the client does: lists the panel keeps are dropped after a change
		for (const done of agentHooks.done) done(op);
		return answer;
	}
};

/** An app that runs on the made-up server. */
export const startFakeApp = (name: string): Promise<unknown> =>
	standInAgent.call('pm2.start', {
		name,
		script: `/srv/${name}/server.js`,
		cwd: `/srv/${name}`,
		user: 'caddy',
		interpreter: '/opt/atc-server/runtimes/v26.15.0/bin/node',
		logDir: `/srv/${name}/logs`
	} as never);
