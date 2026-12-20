// ufw, the firewall of Ubuntu and Debian. `--force` skips its question; rule numbers shift after
// every change, so they are read again right before a deletion.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { FirewallRule, OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { hasProgram } from './files.ts';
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
		const v6 = / \(v6\)$/.test(to) || / \(v6\)$/.test(from);
		rules.push({
			num: Number(m[1]),
			to: to.replace(/ \(v6\)$/, ''),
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

/** The allow rules added before `ufw enable`: SSH and the web ports Caddy serves the panel and the
 * sites on. Without 80/443 the first enable locked the browser out while SSH stayed open. A port an
 * existing ALLOW IN rule already covers (`80/tcp` and `443/tcp` added by hand, or an older
 * `80,443/tcp`) is skipped, so toggling the firewall never leaves duplicate rules behind. */
export function enableAllowRules(
	sshPorts: readonly number[],
	existing: readonly FirewallRule[] = []
): string[][] {
	const covered = (port: number) =>
		existing.some((r) => r.action === 'ALLOW' && r.direction === 'IN' && ruleCovers(r.to, port));
	const rules: string[][] = [];
	for (const p of sshPorts)
		if (!covered(p)) rules.push(['allow', `${p}/tcp`, 'comment', 'ssh (atc)']);
	const web = [80, 443].filter((p) => !covered(p));
	if (web.length === 2) rules.push(['allow', '80,443/tcp', 'comment', 'web (atc)']);
	else for (const p of web) rules.push(['allow', `${p}/tcp`, 'comment', 'web (atc)']);
	return rules;
}

/** Whether a ufw "To" spec (`80/tcp`, `80,443/tcp`, `8000:8100/tcp`, `Anywhere`) includes a port. */
export function ruleCovers(to: string, port: number): boolean {
	const spec = to.split('/')[0]!.split(' ')[0]!;
	if (spec === 'Anywhere') return true;
	return spec.split(',').some((part) => {
		const [a, b] = part.split(':').map(Number);
		return b === undefined ? a === port : a! <= port && port <= b;
	});
}

/** ufw has two grammars: `allow 80/tcp`, and `allow from … port 80 proto tcp`; they do not mix. */
export function addRuleArgs(rule: OpParams<'firewall.rule.add'>): string[] {
	const { action, port, proto, from, comment } = rule;
	const what = from
		? ['from', from, 'to', 'any', 'port', port, ...(proto === 'any' ? [] : ['proto', proto])]
		: [proto === 'any' ? port : `${port}/${proto}`];
	return [action, ...what, ...(comment ? ['comment', comment] : [])];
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
	const head = atTop ? ['insert', '1', r.action] : [r.action];
	return [...head, ...ruleSpec(r), 'comment', tag];
}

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
	await writeFile(`${path}.tmp`, JSON.stringify(rules));
	await rename(`${path}.tmp`, path);
}

const run = (args: readonly string[], timeoutMs = 30_000) => exec('ufw', args, { timeoutMs });
const currentRules = async (): Promise<FirewallRule[]> =>
	parseUfwNumbered((await run(['status', 'numbered'], 15_000)).stdout);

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
		return { installed: true, ...verbose, rules: verbose.active ? await currentRules() : [] };
	},
	enable: async (sshPorts) => {
		for (const args of enableAllowRules(sshPorts, await currentRules())) await run(args);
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
		await run(addRuleArgs({ action, port, proto, from, comment }));
	},
	remove: async (num) => {
		const numbers = numbersToDelete(await currentRules(), num);
		if (!numbers.length) throw new AgentError('not_found', `rule ${num} not found`);
		for (const n of numbers) await run(['--force', 'delete', String(n)]);
	},
	setTagged: async (tag, rules) => {
		const plan = taggedPlan(await readTagged(tag), rules);
		if (plan.clearFirst) {
			// highest number first: deleting one moves only the ones after it
			const old = (await currentRules())
				.filter((r) => r.comment === tag)
				.map((r) => r.num)
				.sort((a, b) => b - a);
			for (const n of old) await run(['--force', 'delete', String(n)]);
		}
		// inserted at the top one by one, so the last goes first: reversed to keep the given order
		for (const r of plan.add.filter((x) => x.first).reverse())
			await run(taggedRuleArgs(r, tag, (await currentRules()).length > 0));
		for (const r of plan.add.filter((x) => !x.first)) await run(taggedRuleArgs(r, tag, false));
		for (const r of plan.remove)
			await exec('ufw', ['--force', 'delete', r.action, ...ruleSpec(r)], {
				timeoutMs: 30_000,
				okCodes: [0, 1]
			});
		await writeTagged(tag, rules);
	}
};
