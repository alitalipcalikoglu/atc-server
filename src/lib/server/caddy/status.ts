// Read-only Caddy facts for the sites page: is it running, which version, which certificates it
// holds. Each call is independent, so a failing certificate listing never hides the status line.
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/deploy.js';
import type { CertFile } from '#lib/certs.js';

export type CaddyInfo = {
	/** False when the agent (or Caddy's admin socket) could not be reached at all. */
	reachable: boolean;
	running: boolean;
	version: string | null;
	configLoaded: boolean;
	/** null when the certificate listing failed. */
	certs: CertFile[] | null;
};

export async function getCaddyInfo(a: AgentLike = agent): Promise<CaddyInfo> {
	const [status, certs] = await Promise.allSettled([
		a.call('caddy.status', {}, { timeoutMs: 8_000 }),
		a.call('caddy.certs', {}, { timeoutMs: 8_000 })
	]);
	return {
		reachable: status.status === 'fulfilled',
		running: status.status === 'fulfilled' && status.value.running,
		version: status.status === 'fulfilled' ? status.value.version : null,
		configLoaded: status.status === 'fulfilled' && status.value.configLoaded,
		certs:
			certs.status === 'fulfilled'
				? certs.value.certs.map((c) => ({
						id: c.id,
						domain: c.domain,
						sans: c.sans,
						issuer: c.issuer,
						notBefore: c.notBefore,
						notAfter: c.notAfter
					}))
				: null
	};
}
