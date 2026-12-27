// The visits of one site: Caddy writes them to a file per site (src/lib/server/caddy/config.ts) and
// turns that file over by size. Read from the newest record back, and emptied with its old copies.
import { constants } from 'node:fs';
import { open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { defineOp } from './registry.ts';

export const CADDY_LOG_DIR = process.env.CADDY_LOG_DIR ?? '/var/log/caddy';
const CHUNK = 256 * 1024;
/** A record longer than this is left out: a header or an address somebody made that long on purpose. */
const LINE_MAX = 64 * 1024;
/** How long one look may take; what was found by then is the answer, and it says so. */
const LOOK_MS = 8000;

export type Visit = {
	at: number;
	ip: string;
	method: string;
	host: string;
	uri: string;
	status: number;
	size: number;
	ms: number;
	agent: string;
	referer: string;
	findings: { rule: number; text: string }[];
	blocked: boolean;
};
type Findings = Map<string, { rules: Visit['findings']; blocked: boolean }>;
type Wanted = {
	status?: string | undefined;
	q?: string | undefined;
	/** Only visits the firewall found something in. */
	found?: boolean | undefined;
	limit: number;
	findings?: Findings;
};

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The rules that weigh what the others found; what they say is no finding of its own. */
const WEIGHS = /^9(?:49|59|80)/;
/** Up to the quoted request, which a visitor writes: nothing after it is believed but the end. */
const RULE = /\[id "(\d{1,9})"\] \[rev "[^"]*"\] \[msg "([^"]*)"\]/;
const REQUEST = /\[unique_id "([\w-]{1,64})"\]$/;

/** What the firewall wrote down, by its number of the request. */
export async function readFindings(dir = CADDY_LOG_DIR): Promise<Findings> {
	const out: Findings = new Map();
	const names = await readdir(dir).catch(() => [] as string[]);
	for (const name of names.filter((n) => /^waf(-\d{4}-[\dT.-]+(-[a-z]+)?)?\.log$/.test(n))) {
		const text = await readPlain(join(dir, name)).catch(() => '');
		for (const line of text.split('\n')) {
			let msg: unknown;
			try {
				msg = (JSON.parse(line) as { msg?: unknown }).msg;
			} catch {
				continue;
			}
			if (typeof msg !== 'string') continue;
			const rule = RULE.exec(msg);
			const id = REQUEST.exec(msg)?.[1];
			if (!rule?.[1] || !id) continue;
			const known = out.get(id) ?? { rules: [], blocked: false };
			out.set(id, known);
			if (msg.slice(0, 200).includes('Coraza: Access denied')) known.blocked = true;
			if (!WEIGHS.test(rule[1]) && known.rules.length < 20)
				known.rules.push({ rule: Number(rule[1]), text: (rule[2] ?? '').slice(0, 200) });
		}
	}
	return out;
}

/** One line of the file as a visit; null for what is none. */
export function visitOf(line: string, findings?: Findings): Visit | null {
	let r: Record<string, unknown>;
	try {
		r = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
	const q = r.request as Record<string, unknown> | undefined;
	if (typeof q !== 'object' || q === null || typeof r.ts !== 'number') return null;
	const found = typeof r.waf === 'string' ? findings?.get(r.waf) : undefined;
	return {
		at: Math.round(r.ts * 1000),
		ip: text(q.client_ip, 64) || text(q.remote_ip, 64),
		method: text(q.method, 16),
		host: text(q.host, 253),
		uri: text(q.uri, 600),
		status: Math.trunc(num(r.status)),
		size: Math.max(0, Math.trunc(num(r.size))),
		ms: Math.max(0, Math.round(num(r.duration) * 10_000) / 10),
		agent: text(r.agent, 300),
		referer: text(r.referer, 300),
		findings: found?.rules ?? [],
		blocked: found?.blocked ?? false
	};
}

function wanted(line: string, w: Wanted): Visit | null {
	if (line.length > LINE_MAX) return null;
	const v = visitOf(line, w.findings);
	if (w.found && !v?.findings.length) return null;
	if (!v || (w.status && String(v.status)[0] !== w.status)) return null;
	const q = w.q?.toLowerCase();
	return !q ||
		`${v.ip} ${v.method} ${v.host}${v.uri} ${v.agent} ${v.referer}`.toLowerCase().includes(q)
		? v
		: null;
}

/** The files of a site, the newest first: the one being written, then the ones put aside. */
async function filesOf(site: string, dir: string): Promise<string[]> {
	const old = new RegExp(`^site-${site}-\\d{4}-\\d{2}-\\d{2}T[0-9.-]+(-[a-z]+)?\\.log(\\.gz)?$`);
	const names = await readdir(dir).catch(() => [] as string[]);
	return [
		...names.filter((n) => n === `site-${site}.log`),
		...names
			.filter((n) => old.test(n))
			.sort()
			.reverse()
	].map((n) => join(dir, n));
}

/** Caddy's own account owns the folder: a link it left there is not followed as root. */
const openPlain = (path: string, flags = constants.O_RDONLY) =>
	open(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);

/** A file of the firewall's findings; Caddy turns it over at 5 MB. */
const FINDINGS_MAX = 16 * 1024 * 1024;
async function readPlain(path: string): Promise<string> {
	const f = await openPlain(path);
	try {
		const s = await f.stat();
		return s.isFile() && s.size <= FINDINGS_MAX ? await f.readFile('utf8') : '';
	} finally {
		await f.close();
	}
}

/** The matching lines of a plain file, read from its end. */
async function fromEnd(path: string, w: Wanted, into: Visit[], late: () => boolean): Promise<void> {
	const f = await openPlain(path);
	try {
		const s = await f.stat();
		if (!s.isFile()) return;
		let end = s.size;
		let rest = Buffer.alloc(0);
		while (end > 0 && into.length < w.limit && !late()) {
			const start = Math.max(0, end - CHUNK);
			const part = Buffer.alloc(end - start);
			const { bytesRead } = await f.read(part, 0, part.length, start);
			// emptied while it was read
			if (bytesRead < part.length) return;
			end = start;
			let block = Buffer.concat([part, rest]);
			if (start > 0) {
				const nl = block.indexOf(10);
				if (nl < 0) {
					// one endless line: what is kept of it stays small, it is left out below
					rest = block.length > LINE_MAX ? block.subarray(0, LINE_MAX + 1) : block;
					continue;
				}
				rest = block.subarray(0, nl);
				block = block.subarray(nl + 1);
			}
			const lines = block.toString('utf8').split('\n');
			for (let i = lines.length - 1; i >= 0 && into.length < w.limit; i--) {
				const v = lines[i] ? wanted(lines[i] ?? '', w) : null;
				if (v) into.push(v);
			}
		}
	} finally {
		await f.close();
	}
}

/** The same of a packed file, which only reads from its start: the last ones that match are kept. */
async function fromPacked(
	path: string,
	w: Wanted,
	into: Visit[],
	late: () => boolean
): Promise<void> {
	const f = await openPlain(path);
	try {
		if (!(await f.stat()).isFile()) return;
		const out = new PassThrough();
		const end = new AbortController();
		const done = pipeline(f.createReadStream({ autoClose: false }), createGunzip(), out, {
			signal: end.signal
		}).catch(() => undefined);
		const last: Visit[] = [];
		const room = w.limit - into.length;
		for await (const line of createInterface({ input: out, crlfDelay: Infinity })) {
			if (late()) break;
			const v = line ? wanted(line, w) : null;
			if (v && last.push(v) > room * 2) last.splice(0, last.length - room);
		}
		end.abort();
		await done;
		into.push(...last.slice(-room).reverse());
	} finally {
		await f.close().catch(() => undefined);
	}
}

/** The newest visits that match; `cut`: the look ended before it had gone through everything. */
export async function readVisits(
	site: string,
	w: Wanted,
	{ dir = CADDY_LOG_DIR, ms = LOOK_MS }: { dir?: string; ms?: number } = {}
): Promise<{ rows: Visit[]; cut: boolean }> {
	const until = Date.now() + ms;
	const late = () => Date.now() > until;
	const rows: Visit[] = [];
	for (const path of await filesOf(site, dir)) {
		if (rows.length >= w.limit || late()) break;
		// turned over or removed while it was looked at: the next one goes on
		await (path.endsWith('.gz') ? fromPacked : fromEnd)(path, w, rows, late).catch(() => undefined);
	}
	return { rows, cut: rows.length < w.limit && late() };
}

/** Empties the file Caddy writes to and removes the old ones; `gone` removes that one as well. */
export async function clearVisits(site: string, gone: boolean, dir = CADDY_LOG_DIR): Promise<void> {
	const now = join(dir, `site-${site}.log`);
	for (const path of await filesOf(site, dir)) {
		if (path !== now || gone) {
			await rm(path, { force: true });
			continue;
		}
		const f = await openPlain(path, constants.O_WRONLY).catch(() => null);
		try {
			const s = await f?.stat();
			if (s?.isFile() && s.nlink === 1) await f?.truncate(0);
		} finally {
			await f?.close();
		}
	}
}

defineOp('caddy.access.read', async ({ site, status, q, found, limit }) =>
	readVisits(site, { status, q, found, limit, findings: await readFindings() })
);
defineOp('caddy.access.clear', async ({ site, gone }) => {
	await clearVisits(site, gone ?? false);
	return { ok: true as const };
});
