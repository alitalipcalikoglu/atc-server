import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { storeKept } from '#lib/server/db/schema.js';

const rows = Array.from({ length: 30 }, (_, i) => ({
	name: `s${i}`,
	dir: `/s${i}`,
	updatedAt: 'x'
}));
const readCompose = vi.fn();
vi.mock('#lib/server/docker/stacks.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listStacks: () => rows,
	getStack: (name: string) => rows.find((r) => r.name === name),
	readCompose
}));
vi.mock('#lib/server/sites/site-rows.js', () => ({ listSites: () => [] }));
vi.mock('#lib/server/docker/docker.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	listContainers: () => Promise.resolve([])
}));
const db = createDb(':memory:');
runMigrations(db);
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	getDb: () => db
}));

const { cleanableVolumes, stackCompose, stackSummaries } = await import('./docker-view.js');
const { bustScope } = await import('#lib/server/platform/cache.js');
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

// audit 2026-12-26: "stop" of a stack removes its containers, and the next clean-up deleted its data
describe('the volumes a clean-up may take', () => {
	const volume = (name: string, project?: string, inUse = false) => ({
		name,
		driver: 'local',
		mountpoint: `/v/${name}`,
		created: null,
		labels: project ? { 'com.docker.compose.project': project } : ({} as Record<string, string>),
		inUse
	});
	beforeEach(() => {
		bustScope('docker');
		readCompose.mockReset();
	});

	it('are the unused ones that belong to nothing', async () => {
		readCompose.mockResolvedValue('volumes:\n  files:\n    external: true\n    name: by-hand\n');
		db.insert(storeKept)
			.values({
				stack: 'wiki',
				source: 'builtin',
				templateId: 'wiki',
				valuesEnc: '',
				removedAt: ''
			})
			.onConflictDoNothing()
			.run();
		const unnamed = 'a'.repeat(64);
		const r = await cleanableVolumes([
			volume('running', undefined, true),
			volume('s3_data', 's3'), // a stack that is stopped
			volume('wiki_db', 'wiki'), // removed from the store with its data kept
			volume('by-hand'), // made by hand, named in the file of a stack
			volume('atc-db-shop-data'), // a database whose container is gone
			volume('old_data', 'old'), // of a project nobody has any more
			volume('orphan'),
			volume(unnamed)
		]);
		expect(r).toEqual({ names: ['old_data', 'orphan', unnamed], owned: 4 });
	});

	it('leave one made by hand alone while the file of a stack cannot be read', async () => {
		readCompose.mockRejectedValue(new Error('gone'));
		const r = await cleanableVolumes([volume('by-hand'), volume('old_data', 'old')]);
		expect(r).toEqual({ names: ['old_data'], owned: 1 });
	});
});
