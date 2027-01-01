// ufw, the firewall of Ubuntu and Debian. `--force` skips its question; rule numbers shift after
// every change, so they are read again right before a deletion.
import { writeDurable } from './system-file.ts';
import { HALVES, HALVES6 } from './halves.ts';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { FirewallRule, OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { ruleCovers, sshReach } from '../../../src/lib/shared/firewall.ts';
import { hasIpv6, hasProgram } from './files.ts';
import { chainOf, hasChain, rulesOnTheWay } from './rule-path.ts';
import { aboutTheSame, notBefore, ruleInTheWay, stillDecides } from './rule-place.ts';
import type { Firewall, TaggedRule } from './types.ts';

/** `ufw status numbered` lines: `[ 1] 22/tcp   ALLOW IN   Anywhere   # ssh`. */
export function parseUfwNumbered(text: string): FirewallRule[] {
	const rules: FirewallRule[] = [];
	for (const raw of text.split('\n')) {
		const m =
			/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)\s+(IN|OUT|FWD)?\s*(.+?)\s*$/.exec(raw);
		if (!m) continue;
		let from = m[5]!;
		let comment: string | null = null;
		const c = from.indexOf('#');
		if (c >= 0) {
			comment = from.slice(c + 1).trim();
			from = from.slice(0, c).trim();
		}
		const to = m[2]!.trim();
		const v6 = / \(v6\)/.test(to) || / \(v6\)$/.test(from);
		rules.push({
			num: Number(m[1]),
			to: to.replace(/ \(v6\)/, ''),
			action: m[3]!,
			direction: m[4] ?? 'IN',
			from: from.replace(/ \(v6\)$/, ''),
			v6,
			comment
		});
	}
	return rules;
}

/** `ufw status verbose` header lines. */
export function parseUfwVerbose(text: string): {
	active: boolean;
	defaultIncoming: string | null;
	defaultOutgoing: string | null;
} {
	const active = /^Status:\s+active/m.test(text);
	const d = /^Default:\s+(\w+)\s+\(incoming\),\s+(\w+)\s+\(outgoing\)/m.exec(text);
	return { active, defaultIncoming: d?.[1] ?? null, defaultOutgoing: d?.[2] ?? null };
}

/** Splits a command line ufw prints, with its single-quoted words. */
const words = (line: string): string[] =>
	[...line.matchAll(/'((?:[^'\\]|\\.)*)'|(\S+)/g)].map((m) => m[1] ?? m[2]!);

/**
 * `ufw show added`: the rules as the commands that made them. The only list ufw gives while it is
 * off, where `status` names none although it holds them all and puts them in force when it is
 * turned on. In the form `status numbered` has, without numbers (0).
 */
export function parseUfwAdded(text: string): FirewallRule[] {
	const rules: FirewallRule[] = [];
	for (const line of text.split('\n')) {
		const w = words(line.trim());
		if (w.shift() !== 'ufw') continue;
		const action = w.shift()?.toUpperCase() ?? '';
		// `ufw route …` rules are about forwarded traffic
		if (!/^(ALLOW|DENY|REJECT|LIMIT)$/.test(action)) continue;
		const direction = w[0] === 'in' || w[0] === 'out' ? w.shift()!.toUpperCase() : 'IN';
		let to = 'Anywhere';
		let from = 'Anywhere';
		let port = '';
		let proto = '';
		let iface = '';
		let comment: string | null = null;
		let side: 'from' | 'to' = 'to';
		while (w.length) {
			const key = w.shift()!;
			if (key === 'on') iface = w.shift() ?? '';
			else if (key === 'log' || key === 'log-all') continue;
			else if (key === 'comment') comment = w.shift() ?? null;
			else if (key === 'proto') proto = w.shift() ?? '';
			else if (key === 'from' || key === 'to') {
				side = key;
				const addr = w.shift() ?? 'any';
				if (addr !== 'any' && key === 'from') from = addr;
				else if (addr !== 'any') to = addr;
			} else if (key === 'port' || key === 'app') {
				const v = w.shift() ?? '';
				if (side === 'to') port = v;
				else from = `${from} ${v}`;
			} else port = key;
		}
		// the short form carries the protocol with the port: `allow 22/tcp`
		const spec = port && proto && !port.includes('/') ? `${port}/${proto}` : port;
		rules.push({
			num: 0,
			to:
				[to === 'Anywhere' && spec ? '' : to, spec].filter(Boolean).join(' ') +
				(iface ? ` on ${iface}` : ''),
			action,
			direction,
			from,
			v6: from.includes(':') || to.includes(':'),
			comment
		});
	}
	return rules;
}

/** The ports of ufw's application profiles (`/etc/ufw/applications.d/*`), by name. */
export function parseProfiles(text: string): Map<string, string> {
	const out = new Map<string, string>();
	let name = '';
	for (const line of text.split('\n')) {
		const head = /^\[(.+)\]\s*$/.exec(line);
		if (head) name = head[1]!;
		const ports = /^ports\s*=\s*(\S+)/.exec(line)?.[1];
		if (name && ports) out.set(name, ports);
	}
	return out;
}

/** Says which ports a rule named after an application profile (`OpenSSH`) stands for. */
export function withProfilePorts(
	rules: readonly FirewallRule[],
	profiles: ReadonlyMap<string, string>
): FirewallRule[] {
	return rules.map((r) => {
		const ports = profiles.get(r.to.replace(/ on \S+$/, ''));
		return ports ? { ...r, ports } : r;
	});
}

/**
 * The allow rules added before `ufw enable`: SSH and the web ports Caddy serves the panel and the
 * sites on. Without 80/443 the first enable locked the browser out while SSH stayed open. A port
 * a rule already lets in (`80/tcp` and `443/tcp` added by hand, an older `80,443/tcp`, SSH for one
 * address only) is left as it is: turning the firewall off and on opens nothing that was closed.
 * A rule of one interface (the VPN's) does not count: when it goes, the port would be shut.
 */
export function enableAllowRules(
	sshPorts: readonly number[],
	existing: readonly FirewallRule[] = []
): string[][] {
	const outside = existing.filter((r) => !/ on \S+$/.test(r.to));
	const covered = (port: number) =>
		outside.some(
			(r) =>
				(r.action === 'ALLOW' || r.action === 'LIMIT') &&
				r.direction === 'IN' &&
				ruleCovers(r, port)
		);
	const rules: string[][] = [];
	for (const p of sshPorts)
		if (!covered(p)) rules.push(['allow', `${p}/tcp`, 'comment', 'ssh (atc)']);
	const web = [80, 443].filter((p) => !covered(p));
	if (web.length === 2) rules.push(['allow', '80,443/tcp', 'comment', 'web (atc)']);
	else for (const p of web) rules.push(['allow', `${p}/tcp`, 'comment', 'web (atc)']);
	return rules;
}

/**
 * A rule somebody added by hand that would shut SSH for everyone once the firewall is on: the
 * command that takes it away. The VPN's own rules shut it on purpose and leave the devices in.
 */
export function sshDenial(
	rules: readonly FirewallRule[],
	sshPorts: readonly number[],
	ownTags: readonly string[]
): string | null {
	const others = rules.filter((r) => !ownTags.includes(r.comment ?? ''));
	// what the panel adds comes last, after every rule that is there
	const then = [
		...others,
		...sshPorts.map((p) => ({ to: `${p}/tcp`, action: 'ALLOW', from: 'Anywhere' }))
	];
	if (sshReach(then, sshPorts) !== 'closed') return null;
	const r = others.find(
		(x) =>
			/^(DENY|REJECT)$/.test(x.action) &&
			x.from === 'Anywhere' &&
			sshPorts.some((p) => ruleCovers(x, p))
	);
	return r
		? `ufw delete ${r.action.toLowerCase()} ${r.to === 'Anywhere' ? 'from any' : r.to}`
		: null;
}

/**
 * ufw takes the first rule that fits: one that refuses an address stands before those that let
 * everyone in, or it never comes to it.
 */
const goesFirst = (rule: OpParams<'firewall.rule.add'>): boolean =>
	rule.from !== undefined && rule.action !== 'allow';

/**
 * ufw has two grammars: `allow 80/tcp`, and `allow from … port 80 proto tcp`; they do not mix.
 * `before`: the number of the rule it goes in front of (rule-place.ts), 0 for the top.
 */
export function addRuleArgs(
	rule: OpParams<'firewall.rule.add'>,
	before: number | null = null
): string[] {
	const { action, port, proto, from, comment } = rule;
	const what = from
		? ['from', from, 'to', 'any', 'port', port, ...(proto === 'any' ? [] : ['proto', proto])]
		: [proto === 'any' ? port : `${port}/${proto}`];
	return [
		...(goesFirst(rule) || before === 0
			? ['prepend']
			: before !== null
				? ['insert', String(before)]
				: []),
		action,
		...what,
		...(comment ? ['comment', comment] : [])
	];
}

/**
 * A rule for any address is two rules in ufw, one for IPv4 and its copy for IPv6: both go, or the
 * port stays open over the other one. Highest number first, since the ones after it move up.
 */
export function numbersToDelete(rules: readonly FirewallRule[], num: number): number[] {
	const rule = rules.find((r) => r.num === num);
	if (!rule) return [];
	const twin = rules.find(
		(r) =>
			r.v6 !== rule.v6 &&
			(['to', 'action', 'direction', 'from', 'comment'] as const).every((k) => r[k] === rule[k])
	);
	return [rule.num, ...(twin ? [twin.num] : [])].sort((a, b) => b - a);
}

/** What a tagged rule matches, as ufw arguments: `3001/tcp`, `in on wg0 from 10.88.0.2 to any port 3001 proto tcp`. */
export function ruleSpec(r: TaggedRule): string[] {
	if (!r.iface && !r.from) return [r.proto === 'any' ? String(r.port) : `${r.port}/${r.proto}`];
	return [
		...(r.iface ? ['in', 'on', r.iface] : []),
		...(r.from ? ['from', r.from] : []),
		'to',
		'any',
		'port',
		String(r.port),
		...(r.proto === 'any' ? [] : ['proto', r.proto])
	];
}

/** ufw arguments of a tagged rule (`insert 1` when it goes to the top of a non-empty list). */
export function taggedRuleArgs(r: TaggedRule, tag: string, atTop: boolean): string[] {
	// the numbers of the IPv6 rules begin after the others: only `prepend` finds their top
	const head = !atTop ? [r.action] : isHalf(r) ? ['prepend', r.action] : ['insert', '1', r.action];
	return [...head, ...ruleSpec(r), 'comment', tag];
}

const isHalf = (r: TaggedRule): boolean =>
	r.action === 'deny' && [...HALVES, ...HALVES6].some((h) => h === r.from);
const forEverybody = (r: TaggedRule): boolean => r.action === 'deny' && !r.iface && !r.from;
const halvesOf = (r: TaggedRule, v6: boolean): TaggedRule[] =>
	forEverybody(r) ? [...HALVES, ...(v6 ? HALVES6 : [])].map((from) => ({ ...r, from })) : [r];

const specKey = (r: TaggedRule): string => [r.action, ...ruleSpec(r)].join(' ');

/**
 * How to get from the tagged rules set before (`null`: not known) to `want` without a moment in
 * which a port is open: the new rules go in first (ufw skips one it already holds), then the ones no
 * longer wanted are deleted by what they match. Unknown earlier rules leave only the old way: all of
 * the tag deleted, then all added.
 */
export function taggedPlan(
	before: readonly TaggedRule[] | null,
	want: readonly TaggedRule[]
): { clearFirst: boolean; add: TaggedRule[]; remove: TaggedRule[] } {
	if (!before) return { clearFirst: true, add: [...want], remove: [] };
	const wanted = new Set(want.map(specKey));
	const held = new Set(before.map(specKey));
	return {
		clearFirst: false,
		add: want.filter((r) => !held.has(specKey(r))),
		remove: before.filter((r) => !wanted.has(specKey(r)))
	};
}

/** The tagged rules last set, kept by the agent: ufw itself does not say which rule a tag set. */
const taggedState = (tag: string) =>
	`/var/lib/atc-server/ufw-${tag.replace(/[^a-z0-9-]/gi, '_')}.json`;

async function readTagged(tag: string): Promise<TaggedRule[] | null> {
	const text = await readFile(taggedState(tag), 'utf8').catch(() => null);
	if (!text) return null;
	try {
		const v = JSON.parse(text) as unknown;
		return Array.isArray(v) ? (v as TaggedRule[]) : null;
	} catch {
		return null;
	}
}

async function writeTagged(tag: string, rules: readonly TaggedRule[]): Promise<void> {
	const path = taggedState(tag);
	await mkdir(dirname(path), { recursive: true });
	await writeDurable(path, JSON.stringify(rules));
}

const run = (args: readonly string[], timeoutMs = 30_000) => exec('ufw', args, { timeoutMs });
const currentRules = async (): Promise<FirewallRule[]> =>
	parseUfwNumbered((await run(['status', 'numbered'], 15_000)).stdout);

const PROFILES = '/etc/ufw/applications.d';
async function profiles(): Promise<Map<string, string>> {
	const files = await readdir(PROFILES).catch(() => []);
	const texts = await Promise.all(
		files.map((f) => readFile(`${PROFILES}/${f}`, 'utf8').catch(() => ''))
	);
	return parseProfiles(texts.join('\n'));
}

/** Every rule ufw holds, in order, whether it is on or not. */
async function storedRules(): Promise<FirewallRule[]> {
	const on = await currentRules();
	const rules = on.length ? on : parseUfwAdded((await run(['show', 'added'], 15_000)).stdout);
	return withProfilePorts(rules, await profiles());
}

/**
 * Where `insert` puts a new rule in front of the one that would take its connections; 0 for the top.
 * `behind` when there is no such place: the rule goes to the end and `way` goes on deciding.
 */
async function placeBefore(
	rule: OpParams<'firewall.rule.add'>
): Promise<{ at: number | null; behind: FirewallRule | null }> {
	const rules = await storedRules();
	const way = ruleInTheWay(rules, rule, OWN_TAGS);
	if (!way) return { at: null, behind: null };
	// While ufw is off its rules have no numbers. Those of IPv4 are listed first, in their order; where
	// the ones of IPv6 begin is not said, and a rule for one such address goes to the top
	const top = !way.num && rule.from?.includes(':') === true;
	if (notBefore(rules, rule, OWN_TAGS, top)) return { at: null, behind: way };
	return { at: top ? 0 : way.num || rules.indexOf(way) + 1, behind: null };
}

/** Deletes every rule with a comment, by what it matches: rules have no numbers while ufw is off. */
async function deleteTagged(tag: string): Promise<void> {
	// highest number first: deleting one moves only the ones after it
	const old = (await currentRules()).filter((r) => r.comment === tag).map((r) => r.num);
	for (const n of old.sort((a, b) => b - a)) await run(['--force', 'delete', String(n)]);
	if (old.length) return;
	const { stdout } = await run(['show', 'added'], 15_000);
	for (const line of stdout.split('\n')) {
		if (parseUfwAdded(line)[0]?.comment !== tag) continue;
		const args = words(line.trim()).slice(1);
		await run(['--force', 'delete', ...args.slice(0, args.lastIndexOf('comment'))]);
	}
}

/** What each line of `ufw show added` matches, written as `specKey` writes it: `allow 3001/tcp`. */
export function addedSpecs(text: string): Set<string> {
	const specs = new Set<string>();
	for (const line of text.split('\n')) {
		const args = words(line.trim());
		if (args[0] !== 'ufw' || args.length < 3) continue;
		const comment = args.lastIndexOf('comment');
		specs.add(args.slice(1, comment < 0 ? undefined : comment).join(' '));
	}
	return specs;
}

/** What `applyTagged` reads and changes: ufw and the agent's record of a tag; a stand-in in tests. */
export type TaggedIo = {
	read(tag: string): Promise<TaggedRule[] | null>;
	write(tag: string, rules: readonly TaggedRule[]): Promise<void>;
	/** Deletes every rule carrying the tag. */
	clear(tag: string): Promise<void>;
	run(args: readonly string[]): Promise<unknown>;
	/** Whether ufw holds a rule at all: `insert 1` needs one to go before. */
	any(): Promise<boolean>;
	/** `ufw show added`. */
	added(): Promise<string>;
	/** Whether ufw takes rules for IPv6. */
	v6(): Promise<boolean>;
};

/**
 * Brings the rules of a tag to `rules` (see `taggedPlan`). A rule that should go and is still held
 * afterwards stays in the record, so the next change finds it and tries again, and the call fails:
 * the rule is in force. Audit 2026-12-23: `ufw delete` exiting with 1 counted as "it was not there"
 * (ufw answers that with a message and 0), the rule left the record and nothing looked for it again.
 */
export async function applyTagged(
	io: TaggedIo,
	tag: string,
	rules: readonly TaggedRule[]
): Promise<void> {
	const v6 = await io.v6();
	const before = await io.read(tag);
	const there = before?.some(forEverybody) ? await io.added().then(addedSpecs, () => null) : null;
	// an agent before 1.93.4 set the deny whole: what ufw holds says which of the two there is
	const set = before?.flatMap((r) =>
		forEverybody(r) ? [r, ...halvesOf(r, true)].filter((x) => !there || there.has(specKey(x))) : [r]
	);
	const want = rules.flatMap((r) => halvesOf(r, v6));
	const plan = taggedPlan(set ?? null, want);
	if (plan.clearFirst) await io.clear(tag);
	// a deny that is new goes to the top: whom the port was open to already goes above it again
	const isNew = new Set(plan.add.map(specKey));
	const above = want.filter(
		(r) =>
			r.first &&
			!isNew.has(specKey(r)) &&
			!isHalf(r) &&
			plan.add.some((a) => isHalf(a) && a.port === r.port && a.proto === r.proto)
	);
	for (const r of above) await io.run(['--force', 'delete', r.action, ...ruleSpec(r)]);
	const first = want.filter((r) => r.first && (isNew.has(specKey(r)) || above.includes(r)));
	// inserted at the top one by one, so the last goes first: reversed to keep the given order
	for (const r of first.reverse()) await io.run(taggedRuleArgs(r, tag, await io.any()));
	for (const r of plan.add.filter((x) => !x.first)) await io.run(taggedRuleArgs(r, tag, false));
	const failed = new Set<string>();
	for (const r of plan.remove)
		await io
			.run(['--force', 'delete', r.action, ...ruleSpec(r)])
			.catch(() => failed.add(specKey(r)));
	// what ufw holds decides; its answer to each delete only when that cannot be read
	const held = plan.remove.length ? await io.added().then(addedSpecs, () => null) : null;
	const kept = plan.remove.filter((r) => (held ?? failed).has(specKey(r)));
	await io.write(tag, [...rules, ...kept]);
	if (kept.length)
		throw new AgentError(
			'exec_failed',
			`the firewall still holds what should be gone: ${kept.map(specKey).join('; ')}`,
			{ reason: 'firewall_rules_kept', rules: kept.map(specKey) }
		);
}

/** Comments of the rules the panel keeps itself (the VPN's, agent/src/ops/vpn-guards.ts). */
const OWN_TAGS = ['atc-vpn'];

/**
 * Where ufw keeps what it was told: the rules (in their order), what happens to the rest, and
 * whether it is on. `ufw reload` reads them again.
 */
export const UFW_STATE = [
	'/etc/ufw/user.rules',
	'/etc/ufw/user6.rules',
	'/etc/default/ufw',
	'/etc/ufw/ufw.conf'
];
export type UfwSnapshot = {
	active: boolean;
	files: Record<string, string | null>;
	/** What the agent had last set under each of its tags: what the files hold of them. */
	tagged: Record<string, TaggedRule[] | null>;
};

/** A file of ufw with new content and the mode it had (ufw complains about one others can write). */
async function putBack(path: string, text: string): Promise<void> {
	const old = await stat(path).catch(() => null);
	await writeDurable(
		path,
		text,
		old ? { mode: old.mode & 0o777, uid: old.uid, gid: old.gid } : { mode: 0o640 }
	);
}

/** The filter table as it is in the kernel; null when it cannot be read. */
const filterTable = (cmd: string): Promise<string | null> =>
	exec(cmd, ['-w', '5', '-S'], { timeoutMs: 10_000 }).then(
		(r) => r.stdout,
		() => null
	);

/** Told to leave IPv6 alone, ufw drops all of it and takes no rule for it. */
const ufwHasV6 = async (): Promise<boolean> =>
	/^IPV6=["']?yes/im.test(await readFile('/etc/default/ufw', 'utf8').catch(() => ''));

const taggedIo: TaggedIo = {
	read: readTagged,
	write: writeTagged,
	clear: deleteTagged,
	run,
	any: async () => (await storedRules()).length > 0,
	added: async () => (await run(['show', 'added'], 15_000)).stdout,
	v6: ufwHasV6
};

/**
 * Packets let in by the rules for `port`/udp, from `iptables -L ufw-user-input -v -n -x`
 * (columns: packets, bytes, target, protocol…, then `udp dpt:<port>`).
 */
export function portPacketCount(listing: string, port: number): number {
	let n = 0;
	for (const line of listing.split('\n')) {
		const cols = line.trim().split(/\s+/);
		if (cols[2] === 'ACCEPT' && cols[3] === 'udp' && new RegExp(`\\bdpt:${port}\\b`).test(line))
			n += Number(cols[0]) || 0;
	}
	return n;
}

async function packets(port: number): Promise<number | null> {
	let seen = false;
	let n = 0;
	for (const [cmd, chain] of [
		['iptables', 'ufw-user-input'],
		['ip6tables', 'ufw6-user-input']
	] as const) {
		const r = await exec(cmd, ['-L', chain, '-v', '-n', '-x'], {
			okCodes: [0, 1, 3],
			timeoutMs: 5_000
		}).catch(() => null);
		if (!r || r.code !== 0) continue;
		seen = true;
		n += portPacketCount(r.stdout, port);
	}
	return seen ? n : null;
}

/**
 * The chain a limited port ends in lets the packet in: written as what it does, so that whoever
 * reads the rules needs no name of ufw's.
 */
const plainly = (rules: string): string =>
	rules.replace(/ -j ufw6?-user-limit-accept$/gm, ' -j ACCEPT');

export const ufw: Firewall = {
	name: 'ufw',
	unit: 'ufw',
	status: async () => {
		if (!(await hasProgram('ufw')))
			return {
				installed: false,
				active: false,
				defaultIncoming: null,
				defaultOutgoing: null,
				rules: []
			};
		const verbose = parseUfwVerbose((await run(['status', 'verbose'], 15_000)).stdout);
		return { installed: true, ...verbose, rules: verbose.active ? await storedRules() : [] };
	},
	enable: async (sshPorts) => {
		const held = await storedRules();
		const shut = sshDenial(held, sshPorts, OWN_TAGS);
		if (shut)
			throw new AgentError(
				'conflict',
				`a firewall rule shuts SSH for everyone; remove it first: ${shut}`,
				{
					reason: 'ssh_denied',
					command: shut
				}
			);
		for (const args of enableAllowRules(sshPorts, held)) await run(args);
		await run(['default', 'deny', 'incoming']);
		await run(['default', 'allow', 'outgoing']);
		await run(['--force', 'enable'], 60_000);
	},
	disable: async () => {
		await run(['disable'], 60_000);
	},
	allow: async (port, comment) => {
		await run(['allow', `${port}/tcp`, 'comment', comment]);
	},
	add: async ({ action, port, proto, from, comment }) => {
		if (proto === 'any' && /[,:]/.test(port))
			throw new AgentError('bad_request', 'multiport rules need a protocol');
		const rule = { action, port, proto, from };
		const first = goesFirst(rule);
		const way = first ? null : ruleInTheWay(await storedRules(), rule, OWN_TAGS);
		// Where a rule about the very same stands already, ufw leaves it or changes it in its place, and
		// adds none where it is told to: that one goes first
		if (first || way)
			for (const old of aboutTheSame(await storedRules(), rule))
				await run(['delete', old, ...addRuleArgs(rule).slice(first ? 2 : 1)]).catch(
					() => undefined
				);
		const { at, behind } = way ? await placeBefore(rule) : { at: null, behind: null };
		await run(addRuleArgs({ ...rule, comment }, at));
		if (behind) return { inFront: { to: behind.to, action: behind.action } };
		return { inFront: first ? null : stillDecides(await storedRules(), rule, OWN_TAGS) };
	},
	remove: async (num) => {
		const numbers = numbersToDelete(await currentRules(), num);
		if (!numbers.length) throw new AgentError('not_found', `rule ${num} not found`);
		for (const n of numbers) await run(['--force', 'delete', String(n)]);
	},
	snapshot: async (): Promise<UfwSnapshot> => {
		const verbose = parseUfwVerbose((await run(['status', 'verbose'], 15_000)).stdout);
		const files: UfwSnapshot['files'] = {};
		for (const path of UFW_STATE) files[path] = await readFile(path, 'utf8').catch(() => null);
		const tagged: UfwSnapshot['tagged'] = {};
		for (const tag of OWN_TAGS) tagged[tag] = await readTagged(tag);
		return { active: verbose.active, files, tagged };
	},
	restore: async (snapshot) => {
		const { active, files, tagged } = snapshot as UfwSnapshot;
		for (const [path, text] of Object.entries(files))
			if (UFW_STATE.includes(path) && text !== null) await putBack(path, text);
		const now = parseUfwVerbose((await run(['status', 'verbose'], 15_000)).stdout);
		if (!active) await run(['disable'], 60_000);
		// `enable` on a firewall that is on reads nothing again
		else await run(now.active ? ['reload'] : ['--force', 'enable'], 60_000);
		// The files are from before, and with them the rules of the VPN from before. What the VPN
		// closes is what it closes now: from what the files hold to what was set last.
		for (const tag of OWN_TAGS) {
			const want = await readTagged(tag);
			if (want)
				await applyTagged(
					{ ...taggedIo, read: () => Promise.resolve(tagged[tag] ?? null) },
					tag,
					want
				);
		}
	},
	tagged: readTagged,
	setTagged: (tag, rules) => applyTagged(taggedIo, tag, rules),
	packets,
	inputRules: async (own = false) => {
		if (!(await hasProgram('ufw'))) return { active: false };
		const rules = (table: string, chain: string) =>
			plainly(own ? chainOf(table, chain) : rulesOnTheWay(table, 'INPUT', chain));
		const v4 = await filterTable('iptables');
		if (v4 === null) return null;
		// ufw calls itself off by the same look
		if (!hasChain(v4, 'ufw-user-input')) return { active: false };
		const four = { active: true as const, v4: rules(v4, 'ufw-user-input') };
		if (!(await ufwHasV6()) || !(await hasIpv6())) return { ...four, v6: null };
		const v6 = await filterTable('ip6tables');
		return v6 === null ? null : { ...four, v6: rules(v6, 'ufw6-user-input') };
	}
};
