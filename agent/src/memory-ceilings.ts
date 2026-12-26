// How much memory the panel and the agent may hold, worked out from the memory of this server.
//
// The panel's ceiling was one fixed pair (512 MB / 1 GB): on a server with 1 GB the upper one was
// more than there is and never came into play. The agent had none: only V8's heap was capped, and
// what lives outside it (text waiting on a connection, buffers) was not. What leaked there was
// paid by whatever the kernel chose to end, often a database (audit 2026-12-23).
//
// The panel gets a drop-in for its unit, written when the agent starts: that is every install,
// every update and every boot, so a server whose memory was changed is followed too. The agent's
// unit also holds its terminals, and a ceiling there would end somebody's shell; the agent watches
// itself instead and starts again, while nothing runs if it can wait for that.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { exec } from './exec.ts';
import { totalMemory } from './os/memory.ts';

const MB = 1024 * 1024;
const clamp = (n: number, low: number, high: number): number =>
	Math.round(Math.min(Math.max(n, low), high));

export type Ceilings = {
	/** systemd: past `highMb` the kernel takes memory back, at `maxMb` the panel is restarted. */
	panel: { highMb: number; maxMb: number };
	/** Past `softMb` the agent starts again once nothing runs, past `hardMb` at once. */
	agent: { softMb: number; hardMb: number };
};

/** The ceilings for a server with `totalBytes` of memory. */
export function ceilingsFor(totalBytes: number): Ceilings {
	const total = totalBytes / MB;
	// never below what the heap caps of the units allow (256 and 192 MB) plus room outside the heap
	const high = clamp(total * 0.4, 320, 512);
	const soft = clamp(total * 0.3, 256, 384);
	return {
		panel: { highMb: high, maxMb: clamp(total * 0.5, high + 128, 1024) },
		agent: { softMb: soft, hardMb: clamp(total * 0.4, soft + 128, 768) }
	};
}

/**
 * Memory the kernel leaves to what must answer when the rest of the server has taken everything:
 * the way in (SSH, Caddy), the panel, the agent (it ends what took the memory) and Docker. It is a
 * protection, not a purchase: only what they really use is kept for them. A tenth of the server at
 * most.
 */
export const RESERVED = {
	'atc-panel': 0.35,
	'atc-agent': 0.3,
	caddy: 0.12,
	docker: 0.12,
	containerd: 0.05,
	ssh: 0.06
} as const;
export function reservedMb(totalBytes: number): Record<keyof typeof RESERVED, number> {
	const all = clamp((totalBytes / MB) * 0.1, 64, 640);
	return Object.fromEntries(
		Object.entries(RESERVED).map(([unit, share]) => [unit, Math.round(all * share)])
	) as Record<keyof typeof RESERVED, number>;
}

export const PANEL_DROP_IN = 'atc-panel.service.d/atc-memory.conf';
const head = (totalBytes: number): string[] => [
	`# Written by the agent of ATC Server at each start, from the memory of this server`,
	`# (${Math.round(totalBytes / MB)} MB). Changes made here are overwritten.`
];
export const dropIn = (c: Ceilings['panel'], totalBytes: number): string =>
	[
		...head(totalBytes),
		'[Service]',
		`MemoryMin=${reservedMb(totalBytes)['atc-panel']}M`,
		`MemoryHigh=${c.highMb}M`,
		`MemoryMax=${c.maxMb}M`,
		''
	].join('\n');

/** The drop-ins of the reserve, the panel's apart (it goes with its ceiling), by path. */
export function reserveDropIns(totalBytes: number): Record<string, string> {
	const mb = reservedMb(totalBytes);
	const file = (section: string, value: number): string =>
		[...head(totalBytes), `[${section}]`, `MemoryMin=${value}M`, ''].join('\n');
	return Object.fromEntries<string>([
		...Object.entries(mb)
			.filter(([unit]) => unit !== 'atc-panel')
			.map(([unit, value]): [string, string] => [
				`${unit}.service.d/atc-memory.conf`,
				file('Service', value)
			]),
		// a group is protected no further than the one it lies in
		[
			'system.slice.d/atc-memory.conf',
			file(
				'Slice',
				Object.values(mb).reduce((a, b) => a + b, 0)
			)
		]
	]);
}

/**
 * Writes the panel's ceiling and the reserve and has systemd read it, which applies it to the running panel as
 * well. Nothing happens when it already says the same. True when it was written.
 */
export async function writePanelCeiling(
	o: { totalBytes?: number; dir?: string; reload?: () => Promise<unknown> } = {}
): Promise<boolean> {
	const total = o.totalBytes ?? totalMemory();
	const files = {
		[PANEL_DROP_IN]: dropIn(ceilingsFor(total).panel, total),
		...reserveDropIns(total)
	};
	let written = false;
	for (const [name, text] of Object.entries(files)) {
		const file = `${o.dir ?? '/etc/systemd/system'}/${name}`;
		if ((await readFile(file, 'utf8').catch(() => null)) === text) continue;
		await mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true, mode: 0o755 });
		await writeFile(file, text, { mode: 0o644 });
		written = true;
	}
	if (!written) return false;
	await (o.reload ?? (() => exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 })))();
	return true;
}

export const OWN_MEMORY_EVERY_MS = 20_000;
/** Looks in a row over a ceiling before it counts: one big answer on its way is no leak. */
export const OWN_MEMORY_ROUNDS = 3;

/**
 * Watches the agent's own memory. `restart` is called once: past the soft ceiling when `idle`
 * says nothing runs, past the hard one whatever runs (work in a scope of its own goes on without
 * the agent, and the next one waits for it). Returns what stops the watch.
 */
export function watchOwnMemory(o: {
	idle: () => boolean;
	restart: (why: { rssMb: number; ceilingMb: number; hard: boolean }) => void;
	ceilings?: Ceilings['agent'];
	rss?: () => number;
	everyMs?: number;
}): () => void {
	const ceilings = o.ceilings ?? ceilingsFor(totalMemory()).agent;
	const rss = o.rss ?? (() => process.memoryUsage.rss());
	let soft = 0;
	let hard = 0;
	let done = false;
	const timer = setInterval(() => {
		if (done) return;
		const rssMb = Math.round(rss() / MB);
		soft = rssMb > ceilings.softMb ? soft + 1 : 0;
		hard = rssMb > ceilings.hardMb ? hard + 1 : 0;
		const overHard = hard >= OWN_MEMORY_ROUNDS;
		if (!overHard && !(soft >= OWN_MEMORY_ROUNDS && o.idle())) return;
		done = true;
		clearInterval(timer);
		o.restart({ rssMb, ceilingMb: overHard ? ceilings.hardMb : ceilings.softMb, hard: overHard });
	}, o.everyMs ?? OWN_MEMORY_EVERY_MS);
	timer.unref();
	return () => {
		done = true;
		clearInterval(timer);
	};
}
