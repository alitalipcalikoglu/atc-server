// regression: when the container list did not come within its time, every running database
// was drawn as "no container", with the red "it was removed" notice and a rebuild button
import { beforeEach, describe, expect, it, vi } from 'vitest';

const docker = vi.hoisted(() => ({
	list: vi.fn(),
	status: vi.fn()
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: vi.fn() }));
vi.mock('#lib/server/databases/database-actions.js', () => ({ createDatabaseAction: vi.fn() }));
vi.mock('#lib/server/databases/rows.js', () => ({
	listDatabases: () => [
		{
			id: 'shop',
			name: 'Shop',
			engine: 'postgres',
			image: 'postgres:17',
			containerName: 'atc-db-shop',
			port: 5000
		},
		{
			id: 'gone',
			name: 'Gone',
			engine: 'redis',
			image: 'redis:8',
			containerName: 'atc-db-gone',
			port: null
		}
	]
}));
vi.mock('#lib/server/standby/standby-actions.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	standbyViews: () => [],
	serverOptions: () => []
}));
vi.mock('#lib/server/docker/docker.js', () => ({ shownContainers: docker.list }));
vi.mock('#lib/server/docker/docker-actions.js', () => ({ statusFor: docker.status }));

const { load } = await import('./+page.server.js');
type Data = Exclude<Awaited<ReturnType<typeof load>>, void> & {
	databases: { state: string | null | undefined }[];
};
const run = async () =>
	(await load({ depends: vi.fn(), locals: { user: { role: 'admin' } } } as unknown as Parameters<
		typeof load
	>[0])) as Data;

beforeEach(() => {
	docker.status.mockResolvedValue({ installed: true, running: true });
	docker.list.mockResolvedValue([{ name: 'atc-db-shop', state: 'running', imageUpdate: false }]);
});

describe('the databases page', () => {
	it('tells a container that runs from one that is not there', async () => {
		const data = await run();
		expect(data.unread).toBeNull();
		expect(data.databases.map((d) => d.state)).toEqual(['running', null]);
		expect(data.dockerInstalled).toBe(true);
	});

	it('knows nothing of the containers when Docker does not list them, and says why', async () => {
		docker.list.mockRejectedValue(new Error('docker.containers timed out'));
		const data = await run();
		expect(data.databases.map((d) => d.state)).toEqual([undefined, undefined]);
		expect(data.unread).toContain('timed out');
	});

	it('does not call Docker "not installed" when its status did not come', async () => {
		docker.status.mockRejectedValue(new Error('agent socket unavailable'));
		const data = await run();
		expect(data.dockerInstalled).toBeNull();
		expect(data.dockerReady).toBe(false);
		expect(data.unread).not.toBeNull();
		// really not installed is still said as that
		docker.status.mockResolvedValue({ installed: false, running: false });
		expect((await run()).dockerInstalled).toBe(false);
	});
});
