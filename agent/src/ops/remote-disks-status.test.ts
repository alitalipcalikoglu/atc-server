import { describe, expect, it, vi } from 'vitest';

const ran: string[] = [];
vi.mock('../exec.ts', async (orig) => ({
	...(await orig<typeof import('../exec.ts')>()),
	exec: (cmd: string) => {
		ran.push(cmd);
		return Promise.resolve({ code: 0, stdout: '', stderr: '' });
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
		const { disks } = await callOp('remotedisk.status', { names: ['media'] } as never);
		expect(ran).toContain('grep');
		expect(disks[0]).toMatchObject({ name: 'media', pending: 0 });
	});
});
