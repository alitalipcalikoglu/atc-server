import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = Array.from({ length: 30 }, (_, i) => ({
	name: `s${i}`,
	dir: `/s${i}`,
	updatedAt: 'x'
}));
const readCompose = vi.fn();
vi.mock('#lib/server/stacks.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listStacks: () => rows,
	getStack: (name: string) => rows.find((r) => r.name === name),
	readCompose
}));
vi.mock('#lib/server/sites.js', () => ({ listSites: () => [] }));
vi.mock('#lib/server/docker.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listContainers: () => Promise.resolve([])
}));

const { stackCompose, stackSummaries } = await import('./docker-view.js');
const { bustScope } = await import('./cache.js');
type Row = Parameters<typeof stackCompose>[0];

describe('the list of stacks', () => {
	beforeEach(() => {
		bustScope('docker');
		readCompose.mockReset();
	});

	// on a server with 29 stacks the question before a start read "Services: ." after a restart
	it('knows the services of every stack at the first look, however many there are', async () => {
		readCompose.mockImplementation(async (row: { name: string }) => {
			await new Promise((r) => setTimeout(r, 1));
			return `services:\n  web-${row.name}:\n    image: a\n`;
		});
		const list = await stackSummaries();
		expect(list.map((s) => s.services)).toEqual(rows.map((r) => [`web-${r.name}`]));
	});

	it('is still shown when a file cannot be read, and the editor is told', async () => {
		readCompose.mockRejectedValue(new Error('gone'));
		expect((await stackSummaries())[0].services).toEqual([]);
		// an empty text would be edited and saved over the real file
		await expect(stackCompose(rows[0] as unknown as Row)).rejects.toThrow('gone');
	});
});
