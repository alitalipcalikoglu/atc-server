// What a packet meets on its way to a chain of the filter table, read from `iptables -S` of the whole
// table. The right rules in a chain close nothing when no rule leads there any more (something flushed
// INPUT or FORWARD), or when one before it already lets the packet in (review 2026-12-25).
import { VPN_INTERFACE } from '../../../src/lib/shared/vpn.ts';

/** The words of a rule; a quoted comment is one word. */
export const ruleWords = (line: string): string[] => line.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];

type Rule = { line: string; when: string[]; target: string };
type Chain = { policy: string; rules: Rule[] };

function parseTable(table: string): Map<string, Chain> {
	const chains = new Map<string, Chain>();
	const chain = (name: string): Chain => {
		const had = chains.get(name);
		if (had) return had;
		const made: Chain = { policy: '', rules: [] };
		chains.set(name, made);
		return made;
	};
	for (const raw of table.split('\n')) {
		const line = raw.trim();
		const w = ruleWords(line);
		const [kind, name] = w;
		if (!name) continue;
		if (kind === '-P') chain(name).policy = w[2] ?? '';
		else if (kind === '-N') chain(name);
		else if (kind === '-A') {
			const when: string[] = [];
			let target = '';
			for (let i = 2; i < w.length; i++) {
				if (w[i] === '-j' || w[i] === '-g') {
					target = w[i + 1] ?? '';
					break;
				}
				// a comment is no condition
				if (w[i] === '--comment') i++;
				else if (!(w[i] === '-m' && w[i + 1] === 'comment')) when.push(w[i]!);
				else i++;
			}
			chain(name).rules.push({ line, when, target });
		}
	}
	return chains;
}

export const hasChain = (table: string, name: string): boolean =>
	table.split('\n').some((l) => l.trim() === `-N ${name}`);

/** The rules of one chain alone. */
export const chainOf = (table: string, name: string): string =>
	table
		.split('\n')
		.filter((l) => l.trim().startsWith(`-A ${name} `))
		.join('\n');

const ENDS = new Set(['ACCEPT', 'DROP', 'REJECT']);
/** Interfaces nothing from the internet comes in on: the server itself, its containers, other tunnels. */
const INSIDE = /^(lo$|docker|br-|virbr|veth|tailscale|zt|tun|tap|wg)/;
export const isInside = (iface: string): boolean =>
	INSIDE.test(iface) &&
	// `wg+` stands for every interface that begins so, the VPN among them
	!(iface.endsWith('+') ? VPN_INTERFACE.startsWith(iface.slice(0, -1)) : iface === VPN_INTERFACE);
const fromInside = (when: readonly string[]): boolean =>
	when.some((w, i) => w === '-i' && when[i - 1] !== '!' && isInside(when[i + 1] ?? ''));

/**
 * The rules a packet passes from `root` (INPUT, FORWARD) through `goal`, as one chain: what lets
 * packets in or drops them before it, then its own rules. Nothing of `goal` when no rule leads there;
 * then what `root` does with the rest decides.
 */
export function rulesOnTheWay(table: string, root: string, goal: string): string {
	const chains = parseTable(table);
	const out: string[] = [];
	const leads = (name: string): boolean =>
		(chains.get(name)?.rules ?? []).some(
			(r) => !r.when.length && (r.target === goal || leads(r.target))
		);

	/** A chain that is only looked into on the way: what it accepts never gets to `goal`. */
	const accepts = (name: string, outer: readonly string[]): void => {
		for (const r of chains.get(name)?.rules ?? []) {
			const when = [...outer, ...r.when];
			if (chains.has(r.target)) accepts(r.target, when);
			else if (r.target === 'ACCEPT' && !fromInside(when))
				out.push(`-A ${name} ${[...when, '-j', 'ACCEPT'].join(' ')}`);
			if (!r.when.length && (ENDS.has(r.target) || r.target === 'RETURN')) return;
		}
	};

	/** True when the way ends here: at `goal`, or at a rule for every packet. */
	const walk = (name: string): boolean => {
		for (const r of chains.get(name)?.rules ?? []) {
			const always = !r.when.length;
			if (r.target === goal) {
				// one that leads there under a condition says nothing of the other packets
				if (!always) continue;
				out.push(...(chains.get(goal)?.rules ?? []).map((g) => g.line));
				return true;
			}
			if (chains.has(r.target)) {
				if (!always || !leads(r.target)) accepts(r.target, r.when);
				else if (walk(r.target)) return true;
			} else if (r.target === 'RETURN' && always) return false;
			else if (ENDS.has(r.target) && !(r.target === 'ACCEPT' && fromInside(r.when))) {
				out.push(r.line);
				if (always) return true;
			}
		}
		return false;
	};
	if (!walk(root) && chains.get(root)?.policy === 'DROP') out.push(`-A ${root} -j DROP`);
	return out.join('\n');
}
