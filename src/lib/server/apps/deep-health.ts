// What the installer and the self-update ask of a release that just started, beyond its own health:
// the root agent answers, runs the same version, and carries out a basic management operation;
// Caddy, which every site and the panel itself go through, runs. Asked from the server itself only.
import { isIP } from 'node:net';
import { PROTOCOL_VERSION } from '#lib/shared/agent/protocol.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';

export type DeepCheck = 'agent' | 'version' | 'system' | 'caddy';
export type DeepHealth = { ok: boolean; failed: DeepCheck[] };

const TIMEOUT_MS = 5000;

/** Whether `address` is this machine (the installer asks without going through Caddy). */
export function isLoopback(address: string): boolean {
	const a = address.startsWith('::ffff:') ? address.slice(7) : address;
	return isIP(a) === 4 ? a.startsWith('127.') : a === '::1';
}

/** Runs every check; each failure is named, none stops the others. */
export async function deepHealth(version: string, a: AgentLike = agent): Promise<DeepHealth> {
	const opts = { timeoutMs: TIMEOUT_MS };
	const [ping, system, caddy] = await Promise.all([
		a.call('agent.ping', {}, opts).catch(() => null),
		a.call('system.info', {}, opts).catch(() => null),
		a.call('caddy.status', {}, opts).catch(() => null)
	]);
	const failed: DeepCheck[] = [];
	if (!ping) failed.push('agent');
	else if (ping.version !== version || ping.protocol !== PROTOCOL_VERSION) failed.push('version');
	if (!system) failed.push('system');
	if (!caddy?.running) failed.push('caddy');
	return { ok: failed.length === 0, failed };
}
