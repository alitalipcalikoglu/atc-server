// The visits of one site: Caddy writes them to a file per site (src/lib/server/caddy/config.ts) and
// turns that file over by size. Read from the newest record back, and emptied with its old copies.
import { constants } from 'node:fs';
import { lstat, open, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { log } from '../log.ts';
import { oneAtATime } from '../one-at-a-time.ts';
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
	/** What the firewall wrote down; asked for only when a visit that is shown has such a record. */
	findings?: () => Promise<Findings>;
};
/** A visit and the number of its request at the firewall. */
type Noted = Visit & { waf?: string };

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The rules that weigh what the others found; what they say is no finding of its own. */
const WEIGHS = /^9(?:49|59|80)/;
/** Up to the quoted request, which a visitor writes: nothing after it is believed but the end. */
const RULE = /\[id "(\d{1,9})"\] \[rev "[^"]*"\] \[msg "([^"]*)"\]/;
const REQUEST = /\[unique_id "([\w-]{1,64})"\]$/;

const WAF_FILE = /^waf(-\d{4}-[\dT.-]+(-[a-z]+)?)?\.log$/;
const wafFiles = async (dir: string): Promise<string[]> =>
	(await readdir(dir).catch(() => [] as string[]))
		.filter((n) => WAF_FILE.test(n))
		.map((n) => join(dir, n));

/** The message in a line of the firewall and the number of its request; null: none of its lines. */
function wafLine(line: string): { msg: string; id: string; at: number } | null {
	try {
		const { msg, ts } = JSON.parse(line) as { msg?: unknown; ts?: unknown };
		const id = typeof msg === 'string' ? REQUEST.exec(msg)?.[1] : undefined;
		return typeof msg === 'string' && id ? { msg, id, at: num(ts) * 1000 } : null;
	} catch {
		return null;
	}
}

/** Lines of a log; a file that was emptied while Caddy wrote to it begins with a hole. */
const linesOf = (text: string): string[] => text.split(/[\n\0]+/).filter(Boolean);

/** What the firewall wrote down, by its number of the request. */
export async function readFindings(dir = CADDY_LOG_DIR): Promise<Findings> {
	const out: Findings = new Map();
	for (const path of await wafFiles(dir)) {
		for (const line of linesOf(await readPlain(path).catch(() => ''))) {
			const said = wafLine(line);
			const rule = said && RULE.exec(said.msg);
			if (!said || !rule?.[1]) continue;
			const known = out.get(said.id) ?? { rules: [], blocked: false };
			out.set(said.id, known);
			if (said.msg.slice(0, 200).includes('Coraza: Access denied')) known.blocked = true;
			if (!WEIGHS.test(rule[1]) && known.rules.length < 20)
				known.rules.push({ rule: Number(rule[1]), text: (rule[2] ?? '').slice(0, 200) });
		}
	}
	return out;
}

/** How long the findings stay in the memory for the next look: somebody goes through the filters. */
const KEPT_MS = 60_000;
let kept: { files: string; findings: Findings } | null = null;
let dropKept: NodeJS.Timeout | undefined;
/**
 * The findings, read by one look at a time and again only when a file changed: up to 20 MB of text
 * are gone through for them.
 */
export const findingsOf = (dir = CADDY_LOG_DIR): Promise<Findings> =>
	oneAtATime('caddy.findings', async () => {
		const stats = await Promise.all(
			(await wafFiles(dir)).map(async (path) => {
				const f = await lstat(path).catch(() => null);
				return f ? [path, f.ino, f.size, f.mtimeMs].join(':') : '';
			})
		);
		const files = stats.sort().join('\n');
		if (kept?.files !== files) kept = { files, findings: await readFindings(dir) };
		clearTimeout(dropKept);
		dropKept = setTimeout(() => (kept = null), KEPT_MS).unref();
		return kept.findings;
	});

/**
 * An address with its letters: Caddy writes `/bo%C5%9F` for `/boş`, and nobody found it by its
 * name. Only letters, marks and digits come out: a line end or a mark that turns the direction of
 * the text stays as it was sent.
 */
export const readableUri = (uri: string): string =>
	uri.replace(/(?:%[C-F][0-9A-F](?:%[89AB][0-9A-F]){1,3})+/gi, (coded) => {
		try {
			const said = decodeURIComponent(coded);
			return /^[\p{L}\p{M}\p{N}]+$/u.test(said) ? said : coded;
		} catch {
			return coded;
		}
	});

/** One line of the file as a visit; null for what is none. */
export function visitOf(line: string): Noted | null {
	let r: Record<string, unknown>;
	try {
		r = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
	const q = r.request as Record<string, unknown> | undefined;
	if (typeof q !== 'object' || q === null || typeof r.ts !== 'number') return null;
	return {
		at: Math.round(r.ts * 1000),
		ip: text(q.client_ip, 64) || text(q.remote_ip, 64),
		method: text(q.method, 16),
		host: text(q.host, 253),
		uri: readableUri(text(q.uri, 2000)).slice(0, 600),
		status: Math.trunc(num(r.status)),
		size: Math.max(0, Math.trunc(num(r.size))),
		ms: Math.max(0, Math.round(num(r.duration) * 10_000) / 10),
		agent: text(r.agent, 300),
		referer: text(r.referer, 300),
		findings: [],
		blocked: false,
		...(typeof r.waf === 'string' && r.waf ? { waf: r.waf } : {})
	};
}

/** `found`: what the firewall found, when only such visits are looked for. */
type Look = Wanted & { known?: Findings };
function wanted(line: string, w: Look): Noted | null {
	if (line.length > LINE_MAX) return null;
	const v = visitOf(line);
	if (w.found && !w.known?.get(v?.waf ?? '')?.rules.length) return null;
	if (!v || (w.status && String(v.status)[0] !== w.status)) return null;
	const fold = (s: string): string => s.toLocaleLowerCase('tr').replaceAll('ı', 'i');
	// typed with its letters or copied as the browser sends it
	const q = w.q && fold(readableUri(w.q));
	return !q ||
		fold(`${v.ip} ${v.method} ${v.host}${v.uri} ${v.agent} ${readableUri(v.referer)}`).includes(q)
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
async function fromEnd(path: string, w: Look, into: Noted[], late: () => boolean): Promise<void> {
	const f = await openPlain(path);
	try {
		const s = await f.stat();
		if (!s.isFile()) return;
		let end = s.size;
		let rest = Buffer.alloc(0);
		while (end > 0 && into.length < w.limit && !late()) {
			let start = Math.max(0, end - CHUNK);
			let part = Buffer.alloc(end - start);
			const { bytesRead } = await f.read(part, 0, part.length, start);
			// emptied while it was read
			if (bytesRead < part.length) return;
			// emptied while Caddy wrote to it: before its next record there is a hole, and nothing else
			const hole = part.lastIndexOf(0);
			if (hole >= 0) {
				part = part.subarray(hole + 1);
				start = 0;
			}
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
	w: Look,
	into: Noted[],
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
		const last: Noted[] = [];
		const room = w.limit - into.length;
		for await (const line of createInterface({ input: out, crlfDelay: Infinity })) {
			if (late()) break;
			const v = line ? wanted(line.replace(/^\0+/, ''), w) : null;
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
	const rows: Noted[] = [];
	const look: Look = { ...w, ...(w.found && w.findings ? { known: await w.findings() } : {}) };
	for (const path of await filesOf(site, dir)) {
		if (rows.length >= w.limit || late()) break;
		// turned over or removed while it was looked at: the next one goes on
		await (path.endsWith('.gz') ? fromPacked : fromEnd)(path, look, rows, late).catch(
			() => undefined
		);
	}
	const known =
		look.known ?? (rows.some((r) => r.waf) && w.findings ? await w.findings() : undefined);
	return {
		rows: rows.map(({ waf, ...visit }) => {
			const found = waf ? known?.get(waf) : undefined;
			return found ? { ...visit, findings: found.rules, blocked: found.blocked } : visit;
		}),
		cut: rows.length < w.limit && late()
	};
}

async function idsIn(path: string, ids: Set<string>): Promise<void> {
	const f = await openPlain(path);
	try {
		if (!(await f.stat()).isFile()) return;
		const from = f.createReadStream({ autoClose: false });
		const input = path.endsWith('.gz') ? from.pipe(createGunzip()) : from;
		from.on('error', (err) => input.destroy(err));
		for await (const line of createInterface({ input, crlfDelay: Infinity })) {
			if (line.length > LINE_MAX && !line.startsWith('\0')) continue;
			const id = line.includes('"waf":"') ? visitOf(line.replace(/^\0+/, ''))?.waf : undefined;
			if (id) ids.add(id);
		}
	} finally {
		await f.close().catch(() => undefined);
	}
}

/**
 * The numbers the firewall gave the requests in these files. One that cannot be read, or was turned
 * over meanwhile, gives none: its findings are of no visit anybody can look at.
 */
async function wafIdsOf(paths: readonly string[]): Promise<Set<string>> {
	const ids = new Set<string>();
	for (const path of paths) await idsIn(path, ids).catch(() => undefined);
	return ids;
}

/** Changes the lines of a file of the firewall, or leaves them out (null), under a Caddy that writes on. */
async function rewrite(path: string, change: (line: string) => string | null): Promise<void> {
	const f = await openPlain(path, constants.O_RDWR | constants.O_APPEND);
	try {
		const s = await f.stat();
		if (!s.isFile() || s.nlink !== 1 || s.size > FINDINGS_MAX) throw new Error('not plain');
		const lines = linesOf(await f.readFile('utf8'));
		const next = lines.map(change).filter((line) => line !== null);
		if (next.length === lines.length && next.every((line, i) => line === lines[i])) return;
		await f.truncate(0);
		if (next.length) await f.appendFile(next.join('\n') + '\n');
	} finally {
		await f.close();
	}
}

/** A line as the encoder of the panel's build writes it (caddy/findings.go); one of those stays. */
function withoutQuotes(line: string): string | null {
	const said = wafLine(line);
	const rule = said && /\[id "\d{1,9}"\] \[rev "[^"]*"\] \[msg "[^"]*"\]/.exec(said.msg)?.[0];
	if (!said || !rule) return null;
	const what = said.msg.slice(0, 200).includes('Coraza: Access denied')
		? 'Access denied'
		: 'Warning';
	const msg = `Coraza: ${what}. ${rule} [unique_id "${said.id}"]`;
	return msg === said.msg ? line : JSON.stringify({ ts: said.at / 1000, msg });
}

/**
 * What the build of before wrote down quotes the requests, a password too: taken out of the files
 * it left, which would hold it for two weeks more.
 */
export async function maskFindings(dir = CADDY_LOG_DIR): Promise<void> {
	for (const path of await wafFiles(dir))
		await rewrite(path, withoutQuotes).catch((err: unknown) => {
			if (!isMissing(err)) log.warn({ err, path }, 'what visitors typed is still in this file');
		});
}

/** A record this young may be of a request that is still answered: its visit is written after it. */
const UNDER_WAY_MS = 60_000;

/**
 * Takes the firewall's records of a site out of its files, which all sites share: they hold parts of
 * what was sent. A record does not name its site; it is known by the visits of the site and, when
 * the visit was turned over and thrown away already, by being of no visit of the other sites.
 * Returns the files it could not do that to.
 */
async function clearFindings(own: ReadonlySet<string>, site: string, dir: string) {
	const left: string[] = [];
	const files = await wafFiles(dir);
	if (!files.length) return left;
	const names = await readdir(dir);
	const mine = new Set((await filesOf(site, dir)).map((p) => basename(p)));
	const others = await wafIdsOf(
		names.filter((n) => /^site-.+\.log(\.gz)?$/.test(n) && !mine.has(n)).map((n) => join(dir, n))
	);
	const stays = (line: string): boolean => {
		const said = wafLine(line);
		if (!said) return false;
		if (own.has(said.id)) return false;
		return others.has(said.id) || Date.now() - said.at < UNDER_WAY_MS;
	};
	for (const path of files) {
		try {
			await rewrite(path, (line) => (stays(line) ? line : null));
		} catch (err) {
			if (!isMissing(err)) left.push(path);
		}
	}
	return left;
}

/** Caddy may put the file aside while its old copies are removed: then there is one more. */
const PASSES = 5;

/**
 * Empties the file Caddy writes to and removes the old ones, with what the firewall wrote down about
 * them; `gone` removes that one as well. Throws with the names of the files that are left.
 */
export async function clearVisits(site: string, gone: boolean, dir = CADDY_LOG_DIR): Promise<void> {
	const now = join(dir, `site-${site}.log`);
	const files = await filesOf(site, dir);
	const left = new Set(await clearFindings(await wafIdsOf(files), site, dir));
	let emptied = false;
	for (let pass = 0; pass < PASSES; pass++) {
		const open = (await filesOf(site, dir)).filter((p) => p !== now || gone || !emptied);
		if (!open.length) break;
		for (const path of open) {
			try {
				if (path !== now || gone) await rm(path, { force: true });
				else {
					await empty(path);
					emptied = true;
				}
				left.delete(path);
			} catch (err) {
				if (isMissing(err)) left.delete(path);
				else left.add(path);
			}
		}
		// what cannot be deleted now cannot be a moment later
		if (open.every((p) => left.has(p))) break;
	}
	for (const path of await filesOf(site, dir)) if (path !== now || gone) left.add(path);
	if (left.size)
		throw new AgentError(
			'exec_failed',
			`these files could not be emptied or deleted: ${[...left].sort().join(', ')}`
		);
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function empty(path: string): Promise<void> {
	const f = await openPlain(path, constants.O_WRONLY);
	try {
		const s = await f.stat();
		if (!s.isFile() || s.nlink !== 1) throw new Error('not a plain file');
		await f.truncate(0);
	} finally {
		await f.close();
	}
}

defineOp('caddy.access.read', ({ site, status, q, found, limit }) =>
	readVisits(site, { status, q, found, limit, findings: () => findingsOf() })
);
defineOp('caddy.access.clear', async ({ site, gone }) => {
	// two at once would each put back the firewall's records the other one takes out
	await oneAtATime('caddy.access.clear', () => clearVisits(site, gone ?? false));
	return { ok: true as const };
});
