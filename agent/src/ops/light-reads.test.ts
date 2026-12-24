// audit 2026-12-23: the rules that look every few minutes asked for all a page shows: the whole
// file system flushed for the disk limits, every unit file listed for the state of the services
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ ran: [] as string[] }));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		const line = [cmd, ...args].join(' ');
		host.ran.push(line);
		let stdout = '';
		if (line.startsWith('systemctl list-units'))
			stdout = JSON.stringify([
				{ unit: 'cron.service', load: 'loaded', active: 'active', sub: 'running', description: '' }
			]);
		if (line.startsWith('systemctl list-unit-files'))
			stdout = JSON.stringify([{ unit_file: 'cron.service', state: 'enabled' }]);
		if (line.startsWith('quotaon')) stdout = 'user quota on / (/dev/sda1) is on\n';
		if (line.startsWith('findmnt'))
			stdout = JSON.stringify({
				filesystems: [{ target: '/', source: '/dev/sda1', fstype: 'ext4', options: 'rw,usrquota' }]
			});
		// not in a container
		return Promise.resolve({
			code: line.startsWith('systemd-detect-virt') ? 1 : 0,
			stdout,
			stderr: ''
		});
	}
}));
vi.mock('../os/files.ts', async (actual) => ({
	...(await actual<typeof import('../os/files.ts')>()),
	hasProgram: () => Promise.resolve(true)
}));

await import('./services.ts');
await import('./quota.ts');
const { callOp } = await import('./op-call.ts');

describe('what a rule reads every few minutes', () => {
	beforeEach(() => {
		host.ran.length = 0;
	});

	it('is the state of the services without what starts with the server', async () => {
		const light = await callOp('service.list', { enabled: false });
		expect(light.services.map((s) => [s.name, s.active])).toEqual([['cron.service', 'active']]);
		expect(host.ran.some((l) => l.includes('list-unit-files'))).toBe(false);
		await callOp('service.list', {});
		expect(host.ran.some((l) => l.includes('list-unit-files'))).toBe(true);
	});

	it('is the use of the accounts without flushing the file system', async () => {
		await callOp('quota.usage', { settled: false });
		expect(host.ran.some((l) => l.startsWith('sync'))).toBe(false);
		expect(host.ran.some((l) => l.startsWith('repquota'))).toBe(true);
		await callOp('quota.usage', {});
		expect(host.ran.some((l) => l.startsWith('sync -f /'))).toBe(true);
	});
});
