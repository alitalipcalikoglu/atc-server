// Turns a Compose file found at a source (a Git repository, an address) into a store template: the
// questions come from its `${VARIABLES}`, the web service and port from its published ports. Only
// what a template can carry is accepted: images from a registry (no `build:`), no files that come
// with the compose file (`./nginx.conf`, an `env_file:` other than the stack's own `.env`). The
// file is edited line by line, so comments, order and quoting stay as the author wrote them; the
// changes: `container_name:` goes (two installs would clash), a `./data` folder mount becomes a
// named volume (kept with the stack and in Docker backups), and the web port is no longer published
// on the host (the site proxies it) but listed under `expose:`.
import * as m from '#lib/paraglide/messages.js';
import {
	blockEnd,
	children,
	keyOf,
	type Line,
	listItems,
	toLines,
	unquote,
	valueOf
} from '#lib/server/docker/compose-lines.js';
import { parseCompose } from '#lib/shared/compose-raw.js';
import { ENV_KEY, PANEL_KEYS, type StoreField } from '#lib/store.js';

export type ComposeProblem =
	| { code: 'no_services' }
	| { code: 'build'; service: string }
	| { code: 'no_image'; service: string }
	| { code: 'env_file'; service: string }
	| { code: 'local_file'; path: string }
	| { code: 'too_many_fields' };

export type ImportedCompose = {
	compose: string;
	services: string[];
	/** The image of each service, as written (it may read a variable). */
	images: Record<string, string>;
	web: { service: string; port: number } | null;
	fields: StoreField[];
};

/** The container port of a `ports:` item and its protocol; null for one that cannot be read. */
export function containerPort(item: string): { port: number; proto: 'tcp' | 'udp' } | null {
	const target = /(?:^|\n)\s*target:\s*['"]?(\d{1,5})/.exec(item);
	if (target) {
		const proto = /(?:^|\n)\s*protocol:\s*['"]?udp/.test(item) ? 'udp' : 'tcp';
		return { port: Number(target[1]), proto };
	}
	const short = unquote(item.split('\n')[0]);
	const m = /^(?:.*:)?(\d{1,5})(?:-\d{1,5})?(?:\/(tcp|udp))?$/.exec(short);
	if (!m) return null;
	const port = Number(m[1]);
	return port >= 1 && port <= 65535 ? { port, proto: m[2] === 'udp' ? 'udp' : 'tcp' } : null;
}

/** A mount source that names a file (has an extension): it comes with the repository. */
const FILE = /\/[^/]*\.[A-Za-z0-9]{1,8}$/;

const VARIABLE =
	/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])((?:[^{}]|\$?\{[^{}]*\})*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

const SECRET = /PASS|SECRET|TOKEN|KEY|SALT/i;

/**
 * A secret somebody else gives out (a key of an API, the password of a mail account): a made-up one
 * opens nothing there, and the app would only say so much later. It is asked for.
 */
const GIVEN =
	/API_?(?:KEY|TOKEN|SECRET)|CLIENT_?SECRET|LICEN[CS]E|OAUTH|(?:^|_)(?:SMTP|MAIL|MAILER|EMAIL|AWS|S3|R2|B2|GITHUB|GITLAB|GOOGLE|OPENAI|ANTHROPIC|STRIPE|PAYPAL|TELEGRAM|SLACK|DISCORD|CLOUDFLARE|CF|TWILIO|SENDGRID|MAILGUN|LDAP|MAXMIND|TAILSCALE|TS)_/i;

const givenHelp = (locale: 'en' | 'tr'): string => m.store_field_given({}, { locale });

const MAX_FIELDS = 30;

/** One question per variable the file reads, in the order they first appear. */
export function composeFields(yaml: string): StoreField[] | null {
	const seen = new Map<string, StoreField>();
	// all uses of one variable together: without a fallback in one of them it is needed, whatever the
	// first one says, and what is filled in counts for all
	const found = new Map<string, { fallback?: string; bare: boolean; must: boolean }>();
	const look = (text: string): void => {
		for (const m of text.matchAll(VARIABLE)) {
			const key = m[1] ?? m[4];
			const use = found.get(key) ?? { bare: false, must: false };
			if (m[2]?.endsWith('?')) use.must = true;
			if (!m[2]?.endsWith('-')) use.bare ||= !m[2]?.endsWith('+');
			// one that reads another variable, or that no line of settings can hold, is no text to fill in
			else if (m[3].length <= 500 && !/[$\r\n]/.test(m[3])) use.fallback ??= m[3];
			found.set(key, use);
			// `${B:-http://${D:-x}}`: what stands in for one variable reads another
			if (m[3]?.includes('$')) look(m[3]);
		}
	};
	// `$$` is a literal dollar for Compose
	look(yaml.replace(/\$\$/g, ''));
	for (const [key, { fallback, bare, must }] of found) {
		if (!ENV_KEY.test(key) || (PANEL_KEYS as readonly string[]).includes(key)) continue;
		const secret = SECRET.test(key);
		const given = secret && GIVEN.test(key);
		seen.set(
			key,
			secret
				? {
						...{ key, label: key, type: 'password' as const },
						...{ required: given && must, generate: !given },
						...(given ? { help: { en: givenHelp('en'), tr: givenHelp('tr') } } : {})
					}
				: {
						key,
						label: key,
						type: 'text',
						required: bare,
						generate: false,
						...(fallback === undefined ? {} : { default: fallback })
					}
		);
	}
	return seen.size > MAX_FIELDS ? null : [...seen.values()];
}

type Service = { name: string; at: number; end: number; keys: Map<string, number> };

type Edit = { start: number; end: number; with: string[] };

/** A folder mounted from beside the file, taken apart: it becomes a volume. */
type Folder = { prefix: string; quote: string; path: string; target: string; tail: string };

/** The service a visitor reaches; `ports`: its `ports:` block, null when it only exposes one. */
type Web = {
	service: Service;
	port: number;
	ports: { at: number; count: number; item: { start: number; end: number } | null } | null;
};

function servicesOf(lines: Line[]): Service[] {
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return [];
	return [...children(lines, top, blockEnd(lines, top, 0))].map(([name, at]) => {
		const end = blockEnd(lines, at, lines[at].indent);
		return { name, at, end, keys: children(lines, at, end) };
	});
}

/** The services with what they take over from an anchor (`<<: *app`), which the lines do not show. */
function whole(yaml: string): Record<string, { image?: unknown; build?: unknown } | undefined> {
	for (const doc of parseCompose(yaml).docs) {
		const own = (doc as { services?: unknown } | null)?.services;
		if (typeof own === 'object' && own !== null) return own as ReturnType<typeof whole>;
	}
	return {};
}

type Whole = ReturnType<typeof whole>;

/** What of a service a template cannot carry. */
function serviceProblems(lines: Line[], list: Service[], all: Whole): ComposeProblem[] {
	const problems: ComposeProblem[] = [];
	for (const s of list) {
		if (s.keys.has('build') || all[s.name]?.build)
			problems.push({ code: 'build', service: s.name });
		else if (!s.keys.has('image') && !all[s.name]?.image)
			problems.push({ code: 'no_image', service: s.name });
		// the stack's own `.env` holds the answers: reading it is fine, another file is not there
		const env = s.keys.get('env_file');
		if (env !== undefined) {
			const value = valueOf(lines[env]);
			const files = value
				? [value]
				: listItems(lines, env).map((i) => /(?:^|\n)\s*path:\s*(.+)/.exec(i.text)?.[1] ?? i.text);
			if (!files.every((f) => ['.env', './.env'].includes(unquote(f))))
				problems.push({ code: 'env_file', service: s.name });
		}
	}
	return problems;
}

/** The files that come with the compose file are no part of a template; its folders become volumes. */
function mounts(lines: Line[]): { folders: Map<number, Folder>; problems: ComposeProblem[] } {
	const problems: ComposeProblem[] = [];
	const folders = new Map<number, Folder>();
	for (const [i, l] of lines.entries()) {
		if (l.blank) continue;
		// `./data:/x`, or `${DATA_LOCATION}:/x` that asks for a folder on the host
		const mount =
			/^(\s*-\s*)(['"])(\.{1,2}\/[^:'"]*|\$\{\w+(?::?-[^}]*)?\})(:\/[^'"]*)\2(\s*(?:#.*)?)$/.exec(
				l.text
			) ??
			/^(\s*-\s*)()(\.{1,2}\/[^:'"\s]*|\$\{\w+(?::?-[^}\s]*)?\})(:\/[^'"\s#]*)(\s*(?:#.*)?)$/.exec(
				l.text
			);
		if (mount && !FILE.test(mount[3])) {
			const [, prefix, quote, path, target, tail] = mount;
			folders.set(i, { prefix, quote, path, target, tail });
			continue;
		}
		const other = /^\s*-\s*['"]?(\.{1,2}(?:\/[^:'"]*)?):/.exec(l.text);
		const source = /^\s*-?\s*(?:source|file):\s*['"]?(\.{1,2}\/[^'"\s]*)/.exec(l.text);
		const path = other?.[1] ?? source?.[1];
		if (path && !problems.some((p) => p.code === 'local_file' && p.path === path))
			problems.push({ code: 'local_file', path });
	}
	return { folders, problems };
}

/** The first service publishing a TCP port; else the first one exposing one. */
function webService(lines: Line[], list: Service[]): Web | null {
	for (const s of list) {
		const at = s.keys.get('ports');
		if (at === undefined) continue;
		const items = listItems(lines, at);
		const item = items.find((i) => containerPort(i.text)?.proto === 'tcp');
		if (!item) continue;
		return {
			service: s,
			port: containerPort(item.text)!.port,
			ports: { at, count: items.length, item: item.start === at ? null : item }
		};
	}
	for (const s of list) {
		const at = s.keys.get('expose');
		const first = at === undefined ? undefined : listItems(lines, at)[0];
		const port = first && containerPort(first.text);
		if (port) return { service: s, port: port.port, ports: null };
	}
	return null;
}

/** Whether a service of the file publishes or exposes the port. */
export function listsPort(yaml: string, service: string, port: number): boolean {
	const lines = toLines(yaml);
	const keys = servicesOf(lines).find((s) => s.name === service)?.keys;
	return ['ports', 'expose'].some((key) => {
		const at = keys?.get(key);
		return (
			at !== undefined && listItems(lines, at).some((i) => containerPort(i.text)?.port === port)
		);
	});
}

/** Each mounted folder a named volume, listed under `volumes:`. */
function volumeEdits(lines: Line[], folders: Map<number, Folder>): Edit[] {
	const edits: Edit[] = [];
	const topVolumes = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'volumes');
	const taken = new Set(
		topVolumes < 0 ? [] : children(lines, topVolumes, blockEnd(lines, topVolumes, 0)).keys()
	);
	const volumeOf = new Map<string, string>();
	for (const [i, f] of folders) {
		let name = volumeOf.get(f.path);
		if (!name) {
			const base =
				(/^\$\{(\w+)/.exec(f.path)?.[1] ?? f.path)
					.replace(/^(\.{1,2}\/)+/, '')
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, '-')
					.replace(/^-+|-+$/g, '') || 'data';
			name = base;
			for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
			taken.add(name);
			volumeOf.set(f.path, name);
		}
		edits.push({
			start: i,
			end: i + 1,
			with: [`${f.prefix}${f.quote}${name}${f.target}${f.quote}${f.tail}`]
		});
	}
	if (volumeOf.size) {
		const entries = [...volumeOf.values()].map((n) => `  ${n}:`);
		if (topVolumes < 0)
			edits.push({ start: lines.length, end: lines.length, with: ['volumes:', ...entries] });
		else {
			const end = blockEnd(lines, topVolumes, 0);
			// `volumes: {}` or an empty block: the entries replace it
			const inline = valueOf(lines[topVolumes]);
			edits.push(
				inline
					? { start: topVolumes, end: topVolumes + 1, with: ['volumes:', ...entries] }
					: { start: end, end, with: entries }
			);
		}
	}
	return edits;
}

/** The web port no longer published on the host (the site proxies it) but listed under `expose:`. */
function webPortEdits(lines: Line[], web: Web): Edit[] {
	const { ports } = web;
	if (!ports) return [];
	const edits: Edit[] = [];
	const pad = ' '.repeat(lines[ports.at].indent);
	const itemPad = `${pad}  `;
	const exposeAt = web.service.keys.get('expose');
	const expose = [`${pad}expose:`, `${itemPad}- '${web.port}'`];
	if (ports.item === null || ports.count === 1) {
		// the web port was the only one published, or a flow list: the block becomes `expose:`
		const end = blockEnd(lines, ports.at, lines[ports.at].indent);
		const rest =
			ports.item === null && ports.count > 1
				? [
						`${pad}ports: [${listItems(lines, ports.at)
							.filter((i) => containerPort(i.text)?.port !== web.port)
							.map((i) => i.text)
							.join(', ')}]`
					]
				: [];
		edits.push({
			start: ports.at,
			end,
			with: exposeAt === undefined ? [...rest, ...expose] : rest
		});
	} else {
		edits.push({ start: ports.item.start, end: ports.item.end, with: [] });
		if (exposeAt === undefined)
			edits.push({ start: web.service.end, end: web.service.end, with: expose });
	}
	if (exposeAt !== undefined) {
		const items = listItems(lines, exposeAt);
		const listed = items.some((i) => containerPort(i.text)?.port === web.port);
		const inline = valueOf(lines[exposeAt]).startsWith('[');
		// in the column of the items that are there: another one would end the list
		const ip = ' '.repeat(
			!inline && items[0] ? lines[items[0].start].indent : lines[exposeAt].indent + 2
		);
		const own = `${ip}- '${web.port}'`;
		// `expose: ["3000"]` holds its items in the line itself: written out, one a line
		if (!listed)
			edits.push(
				inline
					? {
							start: exposeAt,
							end: exposeAt + 1,
							with: [
								`${' '.repeat(lines[exposeAt].indent)}expose:`,
								own,
								...items.map((i) => `${ip}- ${i.text}`)
							]
						}
					: { start: exposeAt + 1, end: exposeAt + 1, with: [own] }
			);
	}
	return edits;
}

export function importCompose(
	yaml: string
): { ok: true; value: ImportedCompose } | { ok: false; problems: ComposeProblem[] } {
	const lines = toLines(yaml);
	const list = servicesOf(lines);
	if (list.length === 0) return { ok: false, problems: [{ code: 'no_services' }] };
	const { folders, problems: files } = mounts(lines);
	const all = whole(yaml);
	const problems = [...serviceProblems(lines, list, all), ...files];
	if (problems.length) return { ok: false, problems };

	const web = webService(lines, list);
	const edits: Edit[] = [
		...volumeEdits(lines, folders),
		...list.flatMap((s) => {
			const at = s.keys.get('container_name');
			return at === undefined ? [] : [{ start: at, end: at + 1, with: [] }];
		}),
		...(web ? webPortEdits(lines, web) : [])
	];
	const out = lines.map((l) => l.text);
	// from the bottom up so earlier indexes stay valid
	for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end))
		out.splice(e.start, e.end - e.start, ...e.with);
	// the questions of the file as it will be installed: a folder variable made a volume is not asked
	const fields = composeFields(out.join('\n'));
	if (!fields) return { ok: false, problems: [{ code: 'too_many_fields' }] };
	return {
		ok: true,
		value: {
			compose: out.join('\n'),
			services: list.map((s) => s.name),
			images: Object.fromEntries(
				list.flatMap((s) => {
					const at = s.keys.get('image');
					const taken = all[s.name]?.image;
					if (at === undefined) return typeof taken === 'string' ? [[s.name, taken]] : [];
					return [[s.name, unquote(valueOf(lines[at]))]];
				})
			),
			web: web && { service: web.service.name, port: web.port },
			fields
		}
	};
}

/**
 * Lists `port` under the service's `expose:` (made when missing): for a file that publishes no port,
 * when the image says which one it serves.
 */
export function addExpose(yaml: string, service: string, port: number): string {
	const lines = toLines(yaml);
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return yaml;
	const at = children(lines, top, blockEnd(lines, top, 0)).get(service);
	if (at === undefined) return yaml;
	const end = blockEnd(lines, at, lines[at].indent);
	const keys = children(lines, at, end);
	const out = lines.map((l) => l.text);
	const expose = keys.get('expose');
	if (expose !== undefined) {
		if (listItems(lines, expose).some((i) => containerPort(i.text)?.port === port)) return yaml;
		out.splice(expose + 1, 0, `${' '.repeat(lines[expose].indent + 2)}- '${port}'`);
		return out.join('\n');
	}
	const first = [...keys.values()][0];
	const pad = ' '.repeat(first === undefined ? lines[at].indent + 2 : lines[first].indent);
	out.splice(end, 0, `${pad}expose:`, `${pad}  - '${port}'`);
	return out.join('\n');
}
