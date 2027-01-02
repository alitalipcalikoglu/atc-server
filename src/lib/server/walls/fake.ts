// The agent of the browser tests for what the apps may reach: everybody under rules was refused one
// address, and a name that begins with "unknown" has none.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams } from '#lib/shared/agent/ops.js';

let targets: OpParams<'walls.apply'>['targets'] = [];

export const fakeAgent: AgentLike = {
	async call(op, params) {
		await Promise.resolve();
		if (op === 'walls.apply') {
			targets = (params as OpParams<'walls.apply'>).targets;
			return { ok: true } as never;
		}
		return {
			state: targets.length ? 'on' : 'off',
			error: null,
			unknown: targets.flatMap((t) =>
				t.allow.map((a) => a.host).filter((h) => h.startsWith('unknown'))
			),
			problems: [],
			refused: targets.map(({ kind, target }) => ({
				kind,
				target,
				address: '198.51.100.20',
				port: 443,
				proto: 'tcp'
			}))
		} as never;
	}
};
