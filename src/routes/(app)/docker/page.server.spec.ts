// regression: a Docker that did not answer was drawn as "Docker is not installed" with the
// install button, and a list that did not come as "no containers"
import { beforeEach, describe, expect, it, vi } from 'vitest';

const docker = vi.hoisted(() => ({
	status: vi.fn(),
	containers: vi.fn(),
	impact: vi.fn()
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: vi.fn() }));
vi.mock('#lib/server/dns/provider.js', () => ({ dnsSettings: () => null }));
// the page's actions are not what is tested: any name asked of these modules is a stub
const stubs = (own: Record<string, unknown> = {}) =>
	new Proxy(own, {
		get: (t, k) => (typeof k === 'string' && k !== 'then' ? (t[k] ?? vi.fn()) : undefined),
		has: () => true
	});
vi.mock('#lib/server/docker/docker-actions.js', () => stubs({ statusFor: docker.status }));
vi.mock('#lib/server/docker/docker-view.js', () => ({
	containerSummaries: docker.containers,
	imageSummaries: () => Promise.resolve([]),
	networkSummaries: () => Promise.resolve([]),
	pruneImpact: docker.impact,
	stackSummaries: () => Promise.resolve([]),
	volumeSummaries: () => Promise.resolve([])
}));
vi.mock('#lib/server/docker/registry-accounts.js', () => ({ registryViews: () => [] }));
vi.mock('#lib/server/docker/docker.js', () => ({ networkNames: () => Promise.resolve(['atc']) }));
vi.mock('#lib/server/docker/stack-actions.js', () => stubs());
vi.mock('#lib/server/sites/site-actions.js', () => stubs());

const { load } = await import('./+page.server.js');
type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;
const run = async (tab = 'containers') =>
	(await load({
		depends: vi.fn(),
		locals: { user: { role: 'admin' } },
		url: new URL(`http://panel.test/docker?tab=${tab}`)
	} as unknown as Parameters<typeof load>[0])) as Data;

beforeEach(() => {
	docker.status.mockResolvedValue({ installed: true, running: true });
	docker.containers.mockResolvedValue([{ id: 'c1' }]);
	docker.impact.mockResolvedValue({ images: { count: 1, bytes: 1 } });
});

describe('the Docker page', () => {
	it('shows what it read', async () => {
		const data = await run();
		expect(data).toMatchObject({ unread: null, listUnread: false, containers: [{ id: 'c1' }] });
	});

	it('has no status, and a reason, when Docker was not heard from', async () => {
		docker.status.mockRejectedValue(new Error('agent connection closed'));
		const data = await run();
		// null, not `installed: false`: the page draws no install card for it
		expect(data.status).toBeNull();
		expect(data.unread).not.toBeNull();
	});

	it('marks the list of the tab as unread, so that it is not drawn as an empty one', async () => {
		docker.containers.mockRejectedValue(new Error('docker.containers timed out'));
		const data = await run();
		expect(data.containers).toEqual([]);
		expect(data.listUnread).toBe(true);
		expect(data.unread).toContain('timed out');
	});

	it('has no effect to confirm when the clean-up could not be measured', async () => {
		docker.impact.mockRejectedValue(new Error('timeout'));
		const data = await run('settings');
		expect(data.impact).toBeNull();
		expect(data.listUnread).toBe(true);
		expect(data.unread).toContain('timeout');
	});
});
