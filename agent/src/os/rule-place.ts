// Where a new rule has to stand. The firewall takes the first rule that fits a connection: one added
// at the end, behind a wider rule that says the opposite, is never come to, and the panel said
// "added" over a port that stayed open.
import { BlockList, isIP } from 'node:net';
import type { FirewallRule, OpParams } from '../../../src/lib/shared/agent/ops.ts';

type NewRule = Pick<OpParams<'firewall.rule.add'>, 'action' | 'port' | 'proto' | 'from'>;
type Part = { first: number; last: number; proto: string };

/** The ports of a rule as ufw writes them (`80,443/tcp`, `8000:8100/udp`, `22`, `Anywhere`); null when it names something else. */
function partsOf(spec: string): Part[] | null {
	const out: Part[] = [];
	for (const one of spec.split('|')) {
		const [list = '', proto = 'any'] = one.trim().split('/');
		if (list === 'Anywhere') {
			out.push({ first: 0, last: 65_535, proto });
			continue;
		}
		for (const range of list.split(',')) {
			if (!/^\d+(:\d+)?$/.test(range)) return null;
			const [first = 0, last = first] = range.split(':').map(Number);
			out.push({ first, last, proto });
		}
	}
	return out;
}
const sameProto = (wide: Part, p: Part): boolean => wide.proto === 'any' || wide.proto === p.proto;
/** Every port of `b` is one of `a`. */
const holdsAll = (a: readonly Part[], b: readonly Part[]): boolean =>
	b.every((p) => a.some((w) => sameProto(w, p) && w.first <= p.first && p.last <= w.last));
const meets = (a: readonly Part[], b: readonly Part[]): boolean =>
	b.some((p) =>
		a.some((w) => (sameProto(w, p) || p.proto === 'any') && w.first <= p.last && p.first <= w.last)
	);

/** Whether the addresses `wide` names include all of `from`; `undefined` and `Anywhere` are everyone. */
function includes(wide: string, from: string | undefined): boolean {
	if (wide === 'Anywhere') return true;
	if (from === undefined) return false;
	const [net = '', bits] = wide.split('/');
	const [address = '', own] = from.split('/');
	const family = isIP(net);
	if (family === 0 || isIP(address) !== family) return false;
	const whole = family === 4 ? 32 : 128;
	if (Number(bits ?? whole) > Number(own ?? whole)) return false;
	const type = family === 4 ? 'ipv4' : 'ipv6';
	const list = new BlockList();
	list.addSubnet(net, Number(bits ?? whole), type);
	return list.check(address, type);
}

/** What is decided: refused, let in, or let in up to a rate. */
const decision = (action: string): string => {
	const a = action.toLowerCase();
	return a === 'reject' ? 'deny' : a;
};

/**
 * The rules that stand against a new one: about the same addresses or more, with another decision.
 * Not the rules of one network interface, and not those the panel keeps itself (`ownTags`): what the
 * VPN closes stays closed.
 */
function against(
	rules: readonly FirewallRule[],
	rule: NewRule,
	ownTags: readonly string[]
): { rule: FirewallRule; parts: Part[] }[] {
	const v6 = rule.from !== undefined && isIP(rule.from.split('/')[0] ?? '') === 6;
	return rules.flatMap((r) => {
		if (r.direction !== 'IN' || / on \S+$/.test(r.to) || ownTags.includes(r.comment ?? ''))
			return [];
		// a rule for one address is about one family
		if (rule.from !== undefined && r.from === 'Anywhere' && r.num > 0 && r.v6 !== v6) return [];
		if (decision(r.action) === decision(rule.action) || !includes(r.from, rule.from)) return [];
		const parts = partsOf(r.ports ?? r.to);
		return parts ? [{ rule: r, parts }] : [];
	});
}
const wanted = (rule: NewRule): Part[] =>
	partsOf(rule.proto === 'any' ? rule.port : `${rule.port}/${rule.proto}`) ?? [];
/** ufw changes a rule about the very same in its place. */
const same = (r: FirewallRule, rule: NewRule): boolean =>
	r.to === (rule.proto === 'any' ? rule.port : `${rule.port}/${rule.proto}`) &&
	r.from === (rule.from ?? 'Anywhere');

/** What the rules about the very same ports and addresses say, in the words `ufw delete` takes. */
export const aboutTheSame = (rules: readonly FirewallRule[], rule: NewRule): string[] => [
	...new Set(rules.filter((r) => same(r, rule)).map((r) => r.action.toLowerCase()))
];

/**
 * The first rule that would take everything the new one is about before it is come to: the new one
 * goes in front of it. Null when none does, or when ufw changes that very rule.
 */
export function ruleInTheWay(
	rules: readonly FirewallRule[],
	rule: NewRule,
	ownTags: readonly string[]
): FirewallRule | null {
	const ports = wanted(rule);
	const all = against(rules, rule, ownTags).filter((x) => holdsAll(x.parts, ports));
	// a rule for everyone is there twice: where it goes is counted among those of IPv4
	const first = (all.find((x) => !x.rule.v6) ?? all[0])?.rule;
	return first && !same(first, rule) ? first : null;
}

/**
 * Whether in front of `way` is no place for the new rule: a rule the panel keeps itself for these ports
 * stands behind it, and an `allow` before that would open to somebody what only the VPN reaches. Asked
 * for each family, whose rules are in an order of their own. With `top` the new one would go before
 * every rule: then the narrower ones that say the opposite count too, they stay in front.
 */
export function notBefore(
	rules: readonly FirewallRule[],
	rule: NewRule,
	ownTags: readonly string[],
	top: boolean
): boolean {
	const ports = wanted(rule);
	const opposed = against(rules, rule, ownTags);
	if (top && opposed.some((x) => meets(x.parts, ports) && !holdsAll(x.parts, ports))) return true;
	return [false, true].some((v6) => {
		const way = opposed.find((x) => x.rule.v6 === v6 && holdsAll(x.parts, ports))?.rule;
		const from = top ? 0 : way ? rules.indexOf(way) : rules.length;
		return rules.slice(from).some((r) => {
			const parts = partsOf(r.ports ?? r.to);
			return (
				ownTags.includes(r.comment ?? '') &&
				(top || r.v6 === v6) &&
				parts !== null &&
				meets(parts, ports)
			);
		});
	});
}

/**
 * A rule about some of the same ports that stays in front of the new one and goes on deciding for
 * them (`allow 8080` before a new `deny 8000:9000`): an exception somebody may want, so it is not
 * overruled but said.
 */
export function stillDecides(
	rules: readonly FirewallRule[],
	rule: NewRule,
	ownTags: readonly string[]
): { to: string; action: string } | null {
	const ports = wanted(rule);
	const own = rules.findIndex(
		(r) => same(r, rule) && decision(r.action) === decision(rule.action) && !r.v6
	);
	const front = own < 0 ? rules : rules.slice(0, own);
	// (one that takes all of it was in the way, and the new rule went before it)
	const found = against(front, rule, ownTags).find(
		(x) => meets(x.parts, ports) && !holdsAll(x.parts, ports)
	)?.rule;
	return found ? { to: found.to, action: found.action } : null;
}
