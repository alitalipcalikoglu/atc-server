// The agent of the browser tests, by operation. The panel has no root agent there, so a call of the
// client is answered by the stand-in that keeps the state of that part of the server; what is not
// listed goes over the socket to the stand-in of the test run (e2e/fake-agent.ts). The code that
// calls the agent knows nothing of it: a module that asked `fake()` for itself skipped its own code
// in every browser test, and nothing told when that code was wrong.
import type { OpName } from '#lib/shared/agent/ops.js';
import { checked } from './checked.js';
import type { AgentLike } from './client.js';

type Load = () => Promise<AgentLike>;

const docker: Load = () => import('#lib/server/docker/docker-fake.js').then((f) => f.fakeAgent);
const security: Load = () =>
	import('#lib/server/security/security-fake.js').then((f) => f.fakeAgent);
const restic: Load = () => import('#lib/server/backup/backup-fake.js').then((f) => f.fakeAgent);
const updates: Load = () => import('#lib/server/panel/updates-fake.js').then((f) => f.fakeAgent);
const quota: Load = () => import('#lib/server/host/disk-quota-fake.js').then((f) => f.fakeAgent);
const vpn: Load = () => import('#lib/server/vpn/fake.js').then((f) => f.fakeVpnAgent);
const walls: Load = () => import('#lib/server/walls/fake.js').then((f) => f.fakeAgent);
const host: Load = () => import('#lib/server/host/system-fake.js').then((f) => f.fakeAgent);
const deps: Load = () => import('#lib/server/panel/deps-fake.js').then((f) => f.fakeAgent);

/** An operation, or every one that begins with `x.*`; the first that fits answers. */
const STAND_INS: readonly (readonly [string, Load])[] = [
	['docker.*', docker],
	['restic.*', restic],
	['sqlite.copies', restic],
	['quota.*', quota],
	['vpn.*', vpn],
	['walls.*', walls],
	['firewall.*', security],
	['fail2ban.*', security],
	['ssh.*', security],
	['undo.*', security],
	['users.*', security],
	['panel.update.*', updates],
	['panel.releases', updates],
	['panel.release.remove', updates],
	['pm2.renew', updates],
	['deps.status', deps],
	['service.*', host],
	['journal.*', host],
	['packages.*', host],
	['process.kill', host],
	['events.follow', host],
	// how often a unit was started again is told by the stand-in on the socket
	...(
		[
			'system.disks',
			'system.info',
			'system.patchRuns',
			'system.poweroff',
			'system.processes',
			'system.reboot',
			'system.selfUsage',
			'system.setAutoUpdates',
			'system.setDns',
			'system.setHostname',
			'system.setLocale',
			'system.setMemoryGuard',
			'system.setNtp',
			'system.setPatchTime',
			'system.setSwap',
			'system.setSwappiness',
			'system.setTimezone',
			'system.settings'
		] satisfies OpName[]
	).map((op) => [op, host] as const)
];

const loaded = new Map<Load, Promise<AgentLike>>();

/** The stand-in that answers `op`, held to the agent's own table; null: none in this process. */
export function standInFor(op: OpName): Promise<AgentLike> | null {
	const load = STAND_INS.find(([name]) =>
		name.endsWith('*') ? op.startsWith(name.slice(0, -1)) : op === name
	)?.[1];
	if (!load) return null;
	let one = loaded.get(load);
	if (!one) loaded.set(load, (one = load().then(checked)));
	return one;
}
