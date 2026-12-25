// Whether a VPN-only port is closed right now, read from the rules in force (`iptables -S` of ufw's
// input chain and of Docker's DOCKER-USER), not from what was asked for: rules can stand in a file and
// not in the kernel, lose their place to a wider one, or be there for IPv4 alone (review 2026-12-25).
import { ruleWords } from '../os/rule-path.ts';
import { VPN_INTERFACE } from '../../../src/lib/shared/vpn.ts';

export type PortGuard = { port: number; proto: 'tcp' | 'udp'; devices: string[] | null };
/**
 * `open`: somebody gets in who should not. `shut`: nobody does, but a device let in cannot either.
 */
export type GuardState = 'set' | 'open' | 'shut';
/** `host`: what comes to the server itself; `docker`: what is sent on to a container. */
export type GuardPath = 'host' | 'docker';

type Rule = {
	from?: string;
	iface?: string;
	notIface?: string;
	proto?: string;
	ports?: string;
	target: string;
	/** It has a condition that is not read here: it may match less than it seems to. */
	partial: boolean;
};

const PASSES = new Set(['ACCEPT', 'RETURN', 'ufw-user-limit-accept']);
const DROPS = new Set(['DROP', 'REJECT']);

function parseRule(line: string, path: GuardPath): Rule | null {
	const w = ruleWords(line);
	if (w[0] !== '-A') return null;
	const rule: Rule = { target: '', partial: false };
	for (let i = 2; i < w.length; i++) {
		const not = w[i] === '!';
		if (not) i++;
		const key = w[i];
		const value = w[++i] ?? '';
		if (key === '-i') rule[not ? 'notIface' : 'iface'] = value;
		else if (not) rule.partial = true;
		else if (key === '-j') {
			rule.target = value;
			break;
		} else if (key === '-s') rule.from = value.replace(/\/32$/, '');
		else if (key === '-p') rule.proto = value;
		else if (key === '-m' || key === '--comment') continue;
		// on Docker's path `--dport` is the container's own port, the published one is `--ctorigdstport`
		else if (path === 'host' && (key === '--dport' || key === '--dports')) rule.ports = value;
		else if (path === 'docker' && key === '--ctorigdstport') rule.ports = value;
		else if (path === 'docker' && key === '--ctstate' && value === 'DNAT') continue;
		else if (path === 'docker' && key === '--ctdir' && value === 'ORIGINAL') continue;
		else rule.partial = true;
	}
	return rule;
}

const covers = (r: Rule, g: PortGuard): boolean =>
	(!r.proto || r.proto === g.proto) &&
	(!r.ports ||
		r.ports.split(',').some((p) => {
			const [from, to = from] = p.split(':').map(Number);
			return from! <= g.port && g.port <= to!;
		}));

/**
 * Walks the chain as a packet for the port does. A rule the administrator made for one address of
 * their own is their exception and counts for nothing; one that lets everybody in, or a device the
 * guard does not name, leaves the port open. The VPN addresses are IPv4: over IPv6 a guard for
 * chosen devices lets nobody in.
 */
export function guardState(
	listing: string,
	guard: PortGuard,
	path: GuardPath,
	v6 = false
): GuardState {
	const wanted = v6 && guard.devices ? [] : guard.devices;
	const letIn = new Set<string>();
	let wholeVpn = false;
	let onlyVpnLeft = false;
	let closed = false;
	for (const line of listing.split('\n')) {
		const r = parseRule(line.trim(), path);
		if (!r || r.partial || !covers(r, guard)) continue;
		if (DROPS.has(r.target)) {
			if (r.from || r.iface) continue;
			if (!r.notIface) closed = true;
			else if (r.notIface === VPN_INTERFACE) onlyVpnLeft = true;
			if (closed || (onlyVpnLeft && wanted === null)) {
				closed = true;
				break;
			}
		} else if (PASSES.has(r.target)) {
			if (r.notIface) return 'open';
			if (r.iface && r.iface !== VPN_INTERFACE) {
				if (!r.from && !onlyVpnLeft) return 'open';
			} else if (r.iface) {
				if (!r.from) {
					if (wanted) return 'open';
					wholeVpn = true;
				} else if (wanted && !wanted.includes(r.from)) return 'open';
				else letIn.add(r.from);
			} else if (!r.from) return 'open';
		}
	}
	if (!closed) return 'open';
	const reached = wanted ? wanted.every((d) => letIn.has(d)) : wholeVpn || onlyVpnLeft;
	return reached || v6 ? 'set' : 'shut';
}
