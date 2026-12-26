import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';

const guards = vi.hoisted(() => ({ known: true }));
const docker = vi.hoisted(() => ({ list: (): Promise<unknown[]> => Promise.resolve([]) }));
vi.mock('#lib/server/docker/docker.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/docker/docker.js')>()),
	listContainers: () => docker.list()
}));
vi.mock('#lib/server/vpn/view.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/vpn/view.js')>()),
	vpnGuards: () => Promise.resolve({ unguarded: [], shut: [], known: guards.known })
}));
// a panel over HTTPS: the finding about plain http is not what these tests are about
vi.mock('#lib/server/config.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/config.js')>();
	return { ...real, config: { ...real.config, SESSION_SECURE: true } };
});
vi.mock('#lib/server/security/security.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/security/security.js')>();
	return {
		...real,
		firewallStatus: async () => ({
			...(await real.firewallStatus()),
			installed: true,
			active: true
		}),
		sshConfig: async () => ({
			...(await real.sshConfig()),
			passwordAuthentication: false,
			permitRootLogin: 'no'
		}),
		fail2banStatus: async () => ({
			...(await real.fail2banStatus()),
			installed: true,
			active: true
		})
	};
});

const {
	cachedFindings,
	dockerOpen,
	findingsNow,
	invalidateFindings,
	loadSecurity,
	PARTIAL_TTL_MS
} = await import('./security-view.js');

const web = {
	name: 'db',
	state: 'running',
	ports: [{ ip: '0.0.0.0', host: 5432, container: 5432, proto: 'tcp' }]
};

beforeEach(() => {
	process.env.ATC_E2E_FAKE_STATS = '1';
	invalidateFindings();
});
afterEach(() => {
	delete process.env.ATC_E2E_FAKE_STATS;
	vi.useRealTimers();
});

// audit 2026-12-23: a container list that Docker did not give read as "no container is open": the
// overview said that all was well while a database port was open to the internet
describe('what the security overview knows of Docker', () => {
	it('is the open ports when Docker answers, and none when there is no Docker', async () => {
		docker.list = () => Promise.resolve([web]);
		expect(await dockerOpen()).toEqual([{ name: 'db', ports: ['5432→5432'] }]);
		expect(await findingsNow()).toEqual(['docker_ports_open']);
		// no socket, or nobody behind it
		docker.list = () => Promise.reject(new AgentError('not_found', 'docker: connect ENOENT'));
		expect(await dockerOpen()).toEqual([]);
		expect(await findingsNow()).toEqual([]);
	});

	it('is "not known" when Docker is there and does not answer, never a clean result', async () => {
		for (const err of [
			new AgentError('exec_failed', 'docker timeout'),
			new AgentError('timeout', 'no answer in 20 s'),
			new Error('socket hang up')
		]) {
			docker.list = () => Promise.reject(err);
			expect(await dockerOpen(), err.message).toBeNull();
			expect(await findingsNow(), err.message).toEqual(['docker_unread']);
		}
		const page = await loadSecurity('overview');
		expect(page.findings).toEqual(['docker_unread']);
		expect(page.firewall).toMatchObject({ dockerOpen: [], dockerUnread: true });
		docker.list = () => Promise.resolve([]);
		expect((await loadSecurity('firewall')).firewall).toMatchObject({ dockerUnread: false });
	});

	it('asks again soon after a result it could not complete', async () => {
		vi.useFakeTimers();
		// the stand-in server answers after a moment
		const settle = async <T>(work: Promise<T>): Promise<T> => {
			await vi.advanceTimersByTimeAsync(50);
			return work;
		};
		let asked = 0;
		docker.list = () => {
			asked++;
			return Promise.reject(new Error('socket hang up'));
		};
		expect(await settle(cachedFindings())).toEqual(['docker_unread']);
		expect(await settle(cachedFindings())).toEqual(['docker_unread']);
		expect(asked).toBe(1);
		// Docker is back: the half hour of a whole result is not waited for
		docker.list = () => {
			asked++;
			return Promise.resolve([]);
		};
		await vi.advanceTimersByTimeAsync(PARTIAL_TTL_MS + 1);
		expect(await settle(cachedFindings())).toEqual([]);
		expect(asked).toBe(2);
		await vi.advanceTimersByTimeAsync(PARTIAL_TTL_MS + 1);
		expect(await settle(cachedFindings())).toEqual([]);
		expect(asked).toBe(2);
	});
});

// review 2026-12-25: VPN-only ports nobody could check read as closed
it('names VPN guards that could not be read, and looks again soon', async () => {
	vi.useFakeTimers();
	docker.list = () => Promise.resolve([]);
	const settle = async <T>(work: Promise<T>): Promise<T> => {
		await vi.advanceTimersByTimeAsync(50);
		return work;
	};
	guards.known = false;
	expect(await settle(cachedFindings())).toEqual(['vpn_ports_unread']);
	guards.known = true;
	expect(await settle(cachedFindings())).toEqual(['vpn_ports_unread']);
	await vi.advanceTimersByTimeAsync(PARTIAL_TTL_MS + 1);
	expect(await settle(cachedFindings())).toEqual([]);
});
