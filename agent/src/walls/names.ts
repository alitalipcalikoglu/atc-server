// The addresses behind the names an app may reach. The rules know addresses only, and a large
// service answers with other ones every minute: each name is asked again the moment its answer runs
// out, over the same name server the apps ask, and every address seen stays allowed for a week.
import { Resolver } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { log } from '../log.ts';

const KEEP_MS = 7 * 24 * 3600_000;
const SOONEST_MS = 5_000;
const LATEST_MS = 5 * 60_000;
/** A name that gives no address is asked again after this. */
const RETRY_MS = 30_000;
/** More than any service shows in a week; a name that answers at random does not fill the rules. */
const MOST = 2_000;

export type Answer = { address: string; ttl: number };
export type Ask = (name: string) => Promise<Answer[]>;

const resolver = new Resolver({ timeout: 3_000, tries: 2 });

/** The addresses a name has in the text of /etc/hosts. */
export const inHosts = (text: string, name: string): string[] =>
	text.split('\n').flatMap((line) => {
		const [address = '', ...known] = line.replace(/#.*/, '').trim().split(/\s+/);
		return known.some((k) => k.toLowerCase() === name.toLowerCase()) ? [address] : [];
	});

/**
 * What DNS says, and the address of a name that only /etc/hosts knows. Not `lookup`: while DNS is
 * down each of its questions holds one of the four threads the files of the agent are read with.
 */
const askServer: Ask = async (name) => {
	const [v4, v6] = await Promise.all([
		resolver.resolve4(name, { ttl: true }).catch(() => [] as Answer[]),
		resolver.resolve6(name, { ttl: true }).catch(() => [] as Answer[])
	]);
	if (v4.length + v6.length) return [...v4, ...v6];
	const own = inHosts(await readFile('/etc/hosts', 'utf8').catch(() => ''), name);
	if (!own.length) throw new Error(`${name} has no address`);
	return own.map((address) => ({ address, ttl: 60 }));
};

type Name = { seen: Map<string, number>; timer: NodeJS.Timeout | null; found: boolean };

/** `changed` is called when a name has an address it did not have. */
export function watchNames(o: {
	changed: () => void;
	ask?: Ask;
	now?: () => number;
	/** The addresses an earlier agent saw: allowed until the names have answered. */
	before?: Record<string, Record<string, number>>;
}) {
	const ask = o.ask ?? askServer;
	const now = o.now ?? Date.now;
	const names = new Map<string, Name>();

	async function look(name: string, entry: Name): Promise<void> {
		let wait = RETRY_MS;
		try {
			const answers = await ask(name);
			if (names.get(name) !== entry) return;
			const at = now();
			let fresh = false;
			for (const { address } of answers) {
				fresh ||= !entry.seen.has(address);
				entry.seen.delete(address);
				entry.seen.set(address, at);
			}
			for (const [address, last] of entry.seen)
				if (at - last > KEEP_MS || entry.seen.size > MOST) entry.seen.delete(address);
			entry.found = answers.length > 0;
			if (answers.length)
				wait = Math.min(
					Math.max(Math.min(...answers.map((a) => a.ttl)) * 1000 + 50, SOONEST_MS),
					LATEST_MS
				);
			if (fresh) o.changed();
		} catch (err) {
			if (names.get(name) !== entry) return;
			if (entry.found) log.warn({ err, name }, 'a name an app may reach has no address now');
			entry.found = false;
		}
		entry.timer = setTimeout(() => void look(name, entry), wait);
		entry.timer.unref();
	}

	return {
		/** Follows these names and no others; resolves when each new one was asked once. */
		async follow(wanted: readonly string[]): Promise<void> {
			for (const [name, entry] of names)
				if (!wanted.includes(name)) {
					if (entry.timer) clearTimeout(entry.timer);
					names.delete(name);
				}
			await Promise.all(
				[...new Set(wanted)]
					.filter((name) => !names.has(name))
					.map((name) => {
						const entry: Name = {
							seen: new Map(Object.entries(o.before?.[name] ?? {})),
							timer: null,
							found: false
						};
						names.set(name, entry);
						return look(name, entry);
					})
			);
		},
		addresses: (name: string): string[] => [...(names.get(name)?.seen.keys() ?? [])],
		/** The names that gave no address when they were last asked. */
		unknown: (): string[] => [...names].filter(([, e]) => !e.found).map(([name]) => name),
		/** For the next agent. */
		seen: (): Record<string, Record<string, number>> =>
			Object.fromEntries([...names].map(([name, e]) => [name, Object.fromEntries(e.seen)]))
	};
}
export type NameWatch = ReturnType<typeof watchNames>;
