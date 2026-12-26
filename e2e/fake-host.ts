// TEST ONLY: the remote disks of the stand-in for the agent (e2e/fake-agent.ts), and what its other
// parts share. They refuse what the agent refuses, with its codes.
import { FsFail } from './fake-fs.ts';

/** Remote disk name → host: `wrong.test` refuses the password, `asleep.test` stops answering. */
const disks = new Map<string, string>();

export const str = (v: unknown) =>
	typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
export const refuse = (code: FsFail['code'], message: string): never => {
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
		case 'net.listener':
			return { listening: 1, strangers: [] };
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
