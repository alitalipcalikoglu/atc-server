import { describe, expect, it, vi } from 'vitest';

const ran: string[] = [];
let silent = 'nothing';
let grep = { code: 0, stdout: '', stderr: '' };
vi.mock('../exec.ts', async (orig) => ({
	...(await orig<typeof import('../exec.ts')>()),
	exec: (cmd: string, args: string[]) => {
		ran.push(cmd);
		if (cmd === 'systemctl' && args[0] === 'show' && args.at(-1)?.includes(silent))
			return Promise.reject(new Error('systemctl: timed out'));
		return Promise.resolve(cmd === 'grep' ? grep : { code: 0, stdout: '', stderr: '' });
	}
}));

const { callOp } = await import('./op-call.ts');
await import('./remote-disks.ts');

// review (whole-project analysis): the alert rules asked every minute for a status that searches
// the whole cache of each disk for files still to be sent
describe('remotedisk.status', () => {
	it('searches the cache only when the count of waiting files is wanted', async () => {
		await callOp('remotedisk.status', { names: ['media'], pending: false });
		expect(ran).not.toContain('grep');
		ran.length = 0;
		const { disks } = await callOp('remotedisk.status', { names: ['media'] });
		expect(ran).toContain('grep');
		expect(disks[0]).toMatchObject({ name: 'media', pending: 0 });
		// regression: a cache that cannot be read was reported as nothing waiting
		grep = { code: 2, stdout: '', stderr: 'grep: /cache: Input/output error\n' };
		const again = await callOp('remotedisk.status', { names: ['media'] });
		expect(again.disks[0]?.pending).toBeNull();
	});

	// regression: systemd without an answer for one disk left every disk without a status
	it('says it of the one disk systemd did not answer for', async () => {
		silent = 'media';
		const { disks } = await callOp('remotedisk.status', { names: ['media', 'films'] });
		expect(disks[0]).toMatchObject({
			name: 'media',
			state: 'stopped',
			error: 'systemctl: timed out'
		});
		expect(disks[1]).toMatchObject({ name: 'films', state: 'stopped' });
		expect(disks[1]?.error ?? '').not.toContain('timed out');
	});
});
