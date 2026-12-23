// rpcbind comes with the NFS client and listens on every address; the agent closes it for each NFS
// disk and says so when it could not.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	ran: [] as string[],
	/** units a stop does not stop */
	stuck: new Set<string>(),
	active: new Set<string>(),
	unreadable: false
}));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		const line = [cmd, ...args].join(' ');
		host.ran.push(line);
		if (line.startsWith('systemctl disable --now')) {
			for (const unit of args.slice(2)) if (!host.stuck.has(unit)) host.active.delete(unit);
			return host.stuck.size
				? Promise.resolve({ code: 1, stdout: '', stderr: 'Job failed' })
				: Promise.resolve({ code: 0, stdout: '', stderr: '' });
		}
		if (line.startsWith('systemctl is-active')) {
			if (host.unreadable) return Promise.reject(new Error('systemctl: timed out'));
			const on = host.active.has(args[1]!);
			return Promise.resolve({
				code: on ? 0 : 3,
				stdout: on ? 'active\n' : 'inactive\n',
				stderr: ''
			});
		}
		return Promise.resolve({ code: 0, stdout: '', stderr: '' });
	}
}));

import { closeRpcbind } from './remote-disks.ts';

const UNITS = ['rpcbind.socket', 'rpcbind.service'];
const lines: string[] = [];
const emit = (_event: string, data: unknown) => void lines.push((data as { line: string }).line);

beforeEach(() => {
	host.ran = [];
	host.stuck = new Set();
	host.active = new Set(UNITS);
	host.unreadable = false;
	lines.length = 0;
});

describe('rpcbind beside an NFS disk', () => {
	it('is stopped, looked at, and nothing is said when it is down', async () => {
		expect(await closeRpcbind(emit)).toEqual([]);
		expect(host.ran[0]).toBe('systemctl disable --now rpcbind.socket rpcbind.service');
		expect(host.ran.filter((c) => c.startsWith('systemctl is-active'))).toHaveLength(2);
		expect(lines).toEqual([]);
	});

	// audit 2026-12-23: the answer of the stop was not read, and it was tried once in the life of
	// the server (when the package was installed): a failure left it open to everyone, unsaid
	it('is named in the log of the job and in the answer when it still runs', async () => {
		host.stuck.add('rpcbind.socket');
		const warnings = await closeRpcbind(emit);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('rpcbind.socket could not be stopped');
		expect(warnings[0]).toContain('systemctl disable --now rpcbind.socket rpcbind.service');
		expect(lines).toEqual([`!! ${warnings[0]}`]);
	});

	it('is tried again with the next disk', async () => {
		host.stuck.add('rpcbind.service');
		expect(await closeRpcbind(emit)).toHaveLength(1);
		host.stuck.clear();
		expect(await closeRpcbind(emit)).toEqual([]);
		expect(host.ran.filter((c) => c.startsWith('systemctl disable --now'))).toHaveLength(2);
	});

	it('is not taken for stopped when its state cannot be read', async () => {
		host.unreadable = true;
		expect((await closeRpcbind(emit))[0]).toContain('rpcbind.socket and rpcbind.service');
	});
});
