// TEST ONLY: the accounts, the pm2 processes and the remote disks of the stand-in for the agent
// (e2e/fake-agent.ts). They keep what they were given and refuse what the agent refuses, with its
// codes: agent/src/ops/host-contract.test.ts sends the same steps to both.
import { FsFail } from './fake-fs.ts';

type Account = {
	name: string;
	uid: number;
	gid: number;
	home: string;
	shell: string;
	system: boolean;
};
const users = new Map<string, Account>();
let nextId = 2001;
/** Accounts of the system: never made or removed by the panel. */
const RESERVED = new Set(['root', 'atc-panel', 'caddy', 'www-data', 'nobody', 'sshd']);

type Proc = ReturnType<typeof process>;
const pm2 = new Map<string, Proc>();
function process(name: string, status: string, script: string | null) {
	return {
		name,
		pmId: 0,
		pid: status === 'online' ? 4242 : null,
		status,
		restarts: 0,
		unstableRestarts: 0,
		uptimeMs: status === 'online' ? 1000 : null,
		cpuPct: 0,
		memoryBytes: 1_000_000,
		execMode: 'fork',
		instances: 1,
		cwd: null,
		script,
		user: name,
		interpreter: null,
		outLog: null,
		errLog: null,
		version: null
	};
}

/** Remote disk name → host: `wrong.test` refuses the password, `asleep.test` stops answering. */
const disks = new Map<string, string>();

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const refuse = (code: FsFail['code'], message: string): never => {
	throw new FsFail(code, message);
};

/** The operations answered here; null for any other. */
export function handleHost(
	op: string,
	p: Record<string, unknown>,
	event: (event: string, data: unknown) => void
): Record<string, unknown> | null {
	const name = str(p.name);
	switch (op) {
		case 'users.list':
			return { users: [...users.values()] };
		case 'users.create': {
			if (RESERVED.has(name)) refuse('forbidden', `${name} is reserved`);
			if (users.has(name)) refuse('conflict', `user ${name} already exists`);
			const id = nextId++;
			const system = p.system === true;
			users.set(name, { name, uid: id, gid: id, home: str(p.home), shell: str(p.shell), system });
			return { ok: true, uid: id, gid: id };
		}
		case 'users.delete':
			if (RESERVED.has(name)) refuse('forbidden', `${name} is reserved`);
			if (!users.delete(name)) refuse('exec_failed', `userdel: user '${name}' does not exist`);
			return { ok: true };
		case 'pm2.start':
			pm2.set(name, process(name, 'online', str(p.script) || null));
			return { ok: true, processes: [pm2.get(name)] };
		// the app started last is the one a deploy asks about; its process has the name of its user
		case 'net.listener':
			return { users: [...pm2.keys()].slice(-1).flatMap((k) => k.split(':', 1)) };
		case 'pm2.describe':
			return { processes: [pm2.get(name)].filter(Boolean) };
		case 'pm2.list':
			return { processes: [...pm2.values()] };
		case 'pm2.action': {
			const old = pm2.get(name) ?? refuse('not_found', 'pm2: process or namespace not found');
			if (p.action === 'delete') pm2.delete(name);
			else pm2.set(name, process(name, p.action === 'stop' ? 'stopped' : 'online', old.script));
			return { ok: true, processes: [pm2.get(name)].filter(Boolean) };
		}
		case 'remotedisk.apply': {
			const disk = p.disk as { name: string; host?: string };
			if (p.create === true && disks.has(disk.name))
				refuse('conflict', `${disk.name}: already exists`);
			event('log', { line: 'connecting' });
			if (disk.host === 'wrong.test') refuse('exec_failed', 'mount error(13): Permission denied');
			disks.set(disk.name, disk.host ?? '');
			return { ok: true };
		}
		case 'remotedisk.status':
			return {
				disks: (p.names as string[]).map((disk) => {
					const host = disks.get(disk);
					const refused = host === 'refused.test';
					const asleep = host === 'asleep.test' || host === 'rekeyed.test' || refused;
					return {
						name: disk,
						state: !asleep
							? 'connected'
							: refused
								? 'stopped'
								: host === 'rekeyed.test'
									? 'failing'
									: 'unreachable',
						...(refused ? { retryAt: null } : {}),
						totalBytes: asleep ? null : 2e12,
						usedBytes: asleep ? null : 5e11,
						availableBytes: asleep ? null : 1.5e12,
						pending: asleep ? 2 : 0,
						error: host === 'rekeyed.test' ? 'knownhosts: key mismatch' : null
					};
				})
			};
		case 'remotedisk.reconnect':
			if (!disks.has(name)) refuse('not_found', `${name}: no such disk`);
			if (disks.get(name) === 'asleep.test')
				refuse('exec_failed', 'asleep.test:445 does not answer');
			return { ok: true };
		case 'remotedisk.remove':
			disks.delete(name);
			return { ok: true };
		default:
			return null;
	}
}
