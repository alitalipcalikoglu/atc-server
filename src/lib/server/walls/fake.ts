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
			held: targets.map(({ kind, target }) => ({ kind, target })),
			unknown: targets.flatMap((t) =>
				(t.allow ?? []).map((a) => a.host).filter((h) => h.startsWith('unknown'))
			),
			problems: [],
			refused: targets.flatMap(({ kind, target }) => [
				{
					...{ kind, target, near: false, container: null },
					...{ address: '198.51.100.20', port: 443, proto: 'tcp' }
				},
				{
					...{ kind, target, near: true, container: null },
					...{ address: '127.0.0.1', port: 6400, proto: 'tcp' }
				}
			])
		} as never;
	}
};
