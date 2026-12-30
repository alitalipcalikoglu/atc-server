// Whether a VPN-only port is closed right now, read from the rules in force (`iptables -S` of the
// firewall's input rules and of Docker's DOCKER-USER), not from what was asked for: rules can stand in a file and
// not in the kernel, lose their place to a wider one, or be there for IPv4 alone.
import { HALVES, HALVES6 } from '../os/halves.ts';
import { isInside, ruleWords } from '../os/rule-path.ts';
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
	/** It is for connections that are there already: no new one comes in, or is dropped, by it. */
	later: boolean;
};

const PASSES = new Set(['ACCEPT', 'RETURN']);
const DROPS = new Set(['DROP', 'REJECT']);

const LATER = new Set(['RELATED', 'ESTABLISHED', 'INVALID']);
/** Conditions on who sends: an address range, a hardware address. */
const SOURCES = new Set(['--src-range', '--mac-source']);

/** The conditions of a rule, each with all its values, and where it sends the packet. */
function readRule(w: readonly string[]): { when: [not: boolean, string, string[]][]; to: string } {
	const when: [boolean, string, string[]][] = [];
	let not = false;
	for (let i = 2; i < w.length;) {
		const key = w[i++]!;
		if (key === '!') {
			not = true;
			continue;
		}
		if (key === '-j' || key === '-g') return { when, to: w[i] ?? '' };
		// a comment is one word, whatever it looks like
		if (key === '--comment') i++;
		else {
			const values: string[] = [];
			while (i < w.length && w[i] !== '!' && !w[i]!.startsWith('-')) values.push(w[i++]!);
			when.push([not, key, values]);
		}
		not = false;
	}
	return { when, to: '' };
}

function parseRule(line: string, path: GuardPath): Rule | null {
	const w = ruleWords(line);
	if (w[0] !== '-A') return null;
	const { when, to } = readRule(w);
	const rule: Rule = { target: to, partial: false, later: false };
	for (const [not, key, values] of when) {
		const [value = '', second] = values;
		if (key === '-i') {
			const iface = widened(value);
			if (not) rule.notIface = iface ?? value;
			else if (iface) rule.iface = iface;
			// it lets the VPN in like one for all, but what it drops is not all
			else if (value !== '+') rule.partial = true;
		} else if (not) rule.partial = true;
		else if (key === '-s') rule.from = value.replace(/\/32$/, '');
		else if (key === '-p') rule.proto = value;
		else if (key === '-m') continue;
		// on Docker's path `--dport` is the container's own port, the published one is `--ctorigdstport`
		else if (path === 'host' && (key === '--dport' || key === '--dports')) rule.ports = value;
		else if (path === 'docker' && key === '--ctorigdstport') rule.ports = value;
		else if (path === 'docker' && key === '--ctdir' && value === 'ORIGINAL') continue;
		else if (key === '--ctstate' || key === '--state') {
			const states = value.split(',');
			// every connection begins as a new one; on Docker's path the guarded ones are also DNAT
			if (states.includes('NEW') || (path === 'docker' && states.includes('DNAT'))) continue;
			if (states.every((s) => LATER.has(s))) rule.later = true;
			else rule.partial = true;
		}
		// how `--syn` is listed: the first packet of a connection
		else if (key === '--tcp-flags' && second === 'SYN') continue;
		else {
			rule.partial = true;
			// chosen senders, as with `-s`
			if (SOURCES.has(key)) rule.from ??= value;
		}
	}
	return rule;
}

/**
 * An interface name with a `+` at its end stands for all that begin so. `wg+` holds the VPN and
 * nothing from the internet; a shorter one that holds the VPN may hold any: no name then.
 */
function widened(iface: string): string | undefined {
	if (!iface.endsWith('+')) return iface;
	const start = iface.slice(0, -1);
	if (!VPN_INTERFACE.startsWith(start)) return iface;
	return start.startsWith('wg') ? VPN_INTERFACE : undefined;
}

const covers = (r: Rule, g: PortGuard): boolean =>
	(!r.proto || r.proto === g.proto) &&
	(!r.ports ||
		r.ports.split(',').some((p) => {
			const [from, to = from] = p.split(':').map(Number);
			return from! <= g.port && g.port <= to!;
		}));

/**
 * A rule under a condition not read here closes nothing for sure. One that lets in is taken for an
 * opening: called closed, the port would be open with nobody told.
 */
function partialOpens(r: Rule, wanted: string[] | null, onlyVpnLeft: boolean): boolean {
	if (!PASSES.has(r.target) || (r.iface && isInside(r.iface))) return false;
	const vpn = r.iface === VPN_INTERFACE;
	if (r.from ? !vpn || !wanted || wanted.includes(r.from) : vpn ? !wanted : false) return false;
	return !(r.iface && !vpn && onlyVpnLeft);
}

/** Whom a rule that lets in stands for: everybody, the whole VPN, one device of it, or nobody new. */
function letsIn(
	r: Rule,
	wanted: string[] | null,
	onlyVpnLeft: boolean
): 'all' | 'vpn' | 'none' | { device: string } {
	if (r.notIface) return 'all';
	if (r.iface && r.iface !== VPN_INTERFACE) return !r.from && !onlyVpnLeft ? 'all' : 'none';
	if (!r.iface) return r.from ? 'none' : 'all';
	if (!r.from) return wanted ? 'all' : 'vpn';
	return wanted && !wanted.includes(r.from) ? 'all' : { device: r.from };
}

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
	/** The halves of all addresses nobody has dropped yet (os/halves.ts). */
	const left = new Set<string>(v6 ? HALVES6 : HALVES);
	for (const line of listing.split('\n')) {
		const r = parseRule(line.trim(), path);
		if (!r || r.later || !covers(r, guard)) continue;
		if (r.partial) {
			if (partialOpens(r, wanted, onlyVpnLeft)) return 'open';
			continue;
		}
		if (DROPS.has(r.target)) {
			if (r.iface) continue;
			if (r.from) {
				if (r.notIface || !left.delete(r.from) || left.size > 0) continue;
				closed = true;
			} else if (!r.notIface) closed = true;
			else if (r.notIface === VPN_INTERFACE) onlyVpnLeft = true;
			if (closed || (onlyVpnLeft && wanted === null)) {
				closed = true;
				break;
			}
		} else if (PASSES.has(r.target)) {
			const who = letsIn(r, wanted, onlyVpnLeft);
			if (who === 'all') return 'open';
			if (who === 'vpn') wholeVpn = true;
			else if (who !== 'none') letIn.add(who.device);
		}
	}
	if (!closed) return 'open';
	const reached = wanted ? wanted.every((d) => letIn.has(d)) : wholeVpn || onlyVpnLeft;
	return reached || v6 ? 'set' : 'shut';
}
