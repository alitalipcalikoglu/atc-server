// What a firewall's rules let in, read the way the firewall does: in order, the first match decides.
// The agent (which rules to add before it starts refusing) and the pages read them through here.
import type { FirewallRule } from './agent/ops.ts';

/** The part of a rule that matters here. */
export type ReachRule = Pick<FirewallRule, 'to' | 'action' | 'from'> &
	Partial<Pick<FirewallRule, 'direction' | 'v6' | 'ports'>>;

/**
 * Who reaches a port: everybody, only some addresses, only a network interface of the server (the
 * VPN), or nobody.
 */
export type Reach = 'open' | 'restricted' | 'vpn' | 'closed';
const WIDEST: readonly Reach[] = ['open', 'restricted', 'vpn', 'closed'];

const LETS_IN = new Set(['ALLOW', 'LIMIT']);
const onInterface = (to: string): boolean => / on \S+$/.test(to);

/**
 * Whether the "To" of a rule (`80/tcp`, `80,443/tcp`, `8000:8100/tcp`, `22`, `Anywhere`, an
 * application profile with its ports) includes a TCP port.
 */
export function ruleCovers(rule: Pick<ReachRule, 'to' | 'ports'>, port: number): boolean {
	return (rule.ports ?? rule.to).split('|').some((one) => {
		const [spec = ''] = one.trim().split(' ');
		const [list = '', proto] = spec.split('/');
		if (proto !== undefined && proto !== 'tcp') return false;
		if (list === 'Anywhere') return true;
		return list.split(',').some((part) => {
			const [a = NaN, b = a] = part.split(':').map(Number);
			return a <= port && port <= b;
		});
	});
}

/** Who reaches a TCP port from outside, over IPv4. */
export function portReach(
	rules: readonly ReachRule[],
	port: number,
	defaultIncoming: string | null = 'deny'
): Reach {
	let some: Reach = 'closed';
	for (const r of rules) {
		if (r.v6 || (r.direction ?? 'IN') !== 'IN' || !ruleCovers(r, port)) continue;
		const lets = LETS_IN.has(r.action);
		if (onInterface(r.to)) {
			if (lets && some === 'closed') some = 'vpn';
		} else if (r.from !== 'Anywhere') {
			if (lets) some = 'restricted';
		} else return lets ? 'open' : some;
	}
	return defaultIncoming === 'allow' ? 'open' : some;
}

/** Who reaches SSH: the widest of the ports sshd listens on. */
export function sshReach(
	rules: readonly ReachRule[],
	sshPorts: readonly number[],
	defaultIncoming: string | null = 'deny'
): Reach {
	const each = sshPorts.map((p) => portReach(rules, p, defaultIncoming));
	return WIDEST.find((r) => each.includes(r)) ?? 'closed';
}
