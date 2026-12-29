// The VPN under ATC_E2E_FAKE_STATS=1: an in-process stand-in for the agent's vpn.* ops, so the
// pages can be tested without root or a kernel module. The first device reads as connected.
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';

type FakeVpn = { installed: boolean; applied: OpParams<'vpn.apply'> | null };
const state: FakeVpn = { installed: false, applied: null };

/** A rule on this port reads as not yet guarded on Docker's path. */
export const FAKE_UNGUARDED_PORT = 64999;
/** One on this port shuts a device out that it lets in, and on this one cannot be read. */
export const FAKE_SHUT_PORT = 64998;
export const FAKE_UNREAD_PORT = 64997;

export const fakeVpnAgent: AgentLike = {
	async call(op, params, opts) {
		await sleep(10);
		switch (op) {
			case 'vpn.status': {
				const a = state.applied;
				const on = !!a?.enabled;
				const now = Math.floor(Date.now() / 1000);
				const guardsOn = (port: number) =>
					(a?.guards ?? [])
						.filter((g) => g.port === port)
						.map((g) => ({ port: g.port, proto: g.proto }));
				return {
					installed: state.installed,
					active: on,
					configured: !!a,
					foreign: false,
					dnsActive: on && !!a?.dns.enabled,
					port: on ? (a?.port ?? null) : null,
					// the first device connected: packets reach the port
					portPackets: on ? 420 : null,
					// a port the stand-in "could not close" on Docker's path, for the warning's test
					unguarded: guardsOn(FAKE_UNGUARDED_PORT),
					shut: guardsOn(FAKE_SHUT_PORT),
					guardsKnown: guardsOn(FAKE_UNREAD_PORT).length === 0,
					peers: on
						? (a?.peers ?? []).map((p, i) => ({
								publicKey: p.publicKey,
								endpoint: i === 0 ? '203.0.113.20:51000' : null,
								latestHandshake: i === 0 ? now - 30 : 0,
								rx: i === 0 ? 1_250_000 : 0,
								tx: i === 0 ? 3_400_000 : 0
							}))
						: []
				} as OpResult<typeof op>;
			}
			case 'vpn.peers': {
				const full = await this.call('vpn.status', {});
				return { active: full.active, peers: full.peers } as OpResult<typeof op>;
			}
			case 'vpn.install':
				for (const line of [
					'Installing wireguard-tools dnsmasq-base',
					'WireGuard tools and dnsmasq installed'
				])
					opts?.onEvent?.('log', { line });
				state.installed = true;
				return { ok: true } as OpResult<typeof op>;
			case 'vpn.apply': {
				const p = params as OpParams<'vpn.apply'>;
				state.applied = p;
				return { ok: true, active: p.enabled } as OpResult<typeof op>;
			}
			case 'vpn.remove':
				state.applied = null;
				return { ok: true } as OpResult<typeof op>;
			default:
				throw new Error(`fake vpn: ${op}`);
		}
	}
};
