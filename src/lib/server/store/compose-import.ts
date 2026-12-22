// Turns a Compose file found at a source (a Git repository, an address) into a store template: the
// questions come from its `${VARIABLES}`, the web service and port from its published ports. Only
// what a template can carry is accepted: images from a registry (no `build:`), no files that come
// with the compose file (`./nginx.conf`, an `env_file:` other than the stack's own `.env`). The
// file is edited line by line, so comments, order and quoting stay as the author wrote them; the
// changes: `container_name:` goes (two installs would clash), a `./data` folder mount becomes a
// named volume (kept with the stack and in Docker backups), and the web port is no longer published
// on the host (the site proxies it) but listed under `expose:`.
import { isRootCap } from '#lib/shared/compose-risk.js';
import { PANEL_KEYS, type ComposeFinding, type StoreField } from '#lib/store.js';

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

type Line = { text: string; indent: number; blank: boolean };
const toLines = (yaml: string): Line[] =>
	yaml
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((text) => {
			const body = text.replace(/^\s+/, '');
			return {
				text,
				indent: text.length - body.length,
				blank: body === '' || body.startsWith('#')
			};
		});

/** Index of the line ending the block that starts at `from` (lines deeper than `indent`). */
function blockEnd(lines: Line[], from: number, indent: number): number {
	let i = from + 1;
	while (i < lines.length && (lines[i].blank || lines[i].indent > indent)) i++;
	// trailing blank lines belong to what follows
	while (i - 1 > from && lines[i - 1].blank) i--;
	return i;
}

// a key as written, also in quotes (`"worker":`, `'worker':`): YAML reads all three the same
// (review: a quoted service name was not seen, so it was neither pinned nor named as missed)
const KEY = /^\s*(?:"([^"\\]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s|$)/;
const keyOf = (l: Line): string | null => {
	const k = l.blank ? null : KEY.exec(l.text);
	return k ? (k[1] ?? k[2] ?? k[3] ?? null) : null;
};
const valueOf = (l: Line): string =>
	l.text
		.replace(KEY, '')
		.replace(/\s+#.*$/, '')
		.trim();
const unquote = (s: string): string => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** The direct children of the block opened at `start`: key → line index. */
function children(lines: Line[], start: number, end: number): Map<string, number> {
	const out = new Map<string, number>();
	let indent = -1;
	for (let i = start + 1; i < end; i++) {
		if (lines[i].blank) continue;
		if (indent < 0) indent = lines[i].indent;
		if (lines[i].indent !== indent) continue;
		const k = keyOf(lines[i]);
		if (k) out.set(k, i);
	}
	return out;
}

/** The items of a list block (`- a` lines with their continuation), or a flow list `[a, b]`. */
function listItems(lines: Line[], at: number): { start: number; end: number; text: string }[] {
	const inline = valueOf(lines[at]);
	if (inline.startsWith('['))
		return inline
			.replace(/^\[|\]$/g, '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.map((text) => ({ start: at, end: at, text }));
	const end = blockEnd(lines, at, lines[at].indent);
	const out: { start: number; end: number; text: string }[] = [];
	for (let i = at + 1; i < end; i++) {
		if (lines[i].blank || !/^\s*-(\s|$)/.test(lines[i].text)) continue;
		const e = blockEnd(lines, i, lines[i].indent);
		out.push({
			start: i,
			end: e,
			text: lines
				.slice(i, e)
				.map((l) => l.text.trim().replace(/\s+#.*$/, ''))
				.join('\n')
				.replace(/^-\s*/, '')
		});
	}
	return out;
}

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

const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
const SECRET = /PASS|SECRET|TOKEN|KEY|SALT/i;
const MAX_FIELDS = 30;

/** One question per variable the file reads, in the order they first appear. */
export function composeFields(yaml: string): StoreField[] | null {
	const seen = new Map<string, StoreField>();
	// `$$` is a literal dollar for Compose
	for (const m of yaml.replace(/\$\$/g, '').matchAll(VARIABLE)) {
		const key = m[1] ?? m[4];
		if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key)) continue;
		if ((PANEL_KEYS as readonly string[]).includes(key) || seen.has(key)) continue;
		const fallback = m[2] === '-' || m[2] === ':-' ? m[3] : undefined;
		const secret = SECRET.test(key);
		seen.set(
			key,
			secret
				? { key, label: key, type: 'password', required: false, generate: true }
				: {
						key,
						label: key,
						type: 'text',
						required: fallback === undefined,
						generate: false,
						...(fallback !== undefined && fallback.length <= 500 ? { default: fallback } : {})
					}
		);
	}
	return seen.size > MAX_FIELDS ? null : [...seen.values()];
}

export function importCompose(
	yaml: string
): { ok: true; value: ImportedCompose } | { ok: false; problems: ComposeProblem[] } {
	const lines = toLines(yaml);
	const problems: ComposeProblem[] = [];
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return { ok: false, problems: [{ code: 'no_services' }] };
	const services = children(lines, top, blockEnd(lines, top, 0));
	if (services.size === 0) return { ok: false, problems: [{ code: 'no_services' }] };

	type Service = { name: string; at: number; end: number; keys: Map<string, number> };
	const list: Service[] = [...services].map(([name, at]) => {
		const end = blockEnd(lines, at, lines[at].indent);
		return { name, at, end, keys: children(lines, at, end) };
	});
	for (const s of list) {
		if (s.keys.has('build')) problems.push({ code: 'build', service: s.name });
		else if (!s.keys.has('image')) problems.push({ code: 'no_image', service: s.name });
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
	// files that come with the compose file are not part of a template; a folder becomes a volume
	type Folder = { prefix: string; quote: string; path: string; target: string; tail: string };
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
	if (problems.length) return { ok: false, problems };

	// the web service: the first one publishing a TCP port; else the first one exposing one
	let web: ImportedCompose['web'] = null;
	let webItem: { start: number; end: number } | null = null;
	let webPorts: { at: number; items: number } | null = null;
	for (const s of list) {
		const at = s.keys.get('ports');
		if (at === undefined) continue;
		const items = listItems(lines, at);
		const item = items.find((i) => containerPort(i.text)?.proto === 'tcp');
		if (!item) continue;
		web = { service: s.name, port: containerPort(item.text)!.port };
		webItem = item.start === at ? null : item;
		webPorts = { at, items: items.length };
		break;
	}
	if (!web)
		for (const s of list) {
			const at = s.keys.get('expose');
			const first = at === undefined ? undefined : listItems(lines, at)[0];
			const port = first && containerPort(first.text);
			if (port) {
				web = { service: s.name, port: port.port };
				break;
			}
		}

	// edits, from the bottom up so earlier indexes stay valid
	type Edit = { start: number; end: number; with: string[] };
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
	for (const s of list) {
		const at = s.keys.get('container_name');
		if (at !== undefined) edits.push({ start: at, end: at + 1, with: [] });
	}
	if (web && webPorts) {
		const svc = list.find((s) => s.name === web.service)!;
		const pad = ' '.repeat(lines[webPorts.at].indent);
		const itemPad = `${pad}  `;
		const exposeAt = svc.keys.get('expose');
		const expose = [`${pad}expose:`, `${itemPad}- '${web.port}'`];
		if (webItem === null || webPorts.items === 1) {
			// the web port was the only one published, or a flow list: the block becomes `expose:`
			const end = blockEnd(lines, webPorts.at, lines[webPorts.at].indent);
			const rest =
				webItem === null && webPorts.items > 1
					? [
							`${pad}ports: [${listItems(lines, webPorts.at)
								.filter((i) => containerPort(i.text)?.port !== web.port)
								.map((i) => i.text)
								.join(', ')}]`
						]
					: [];
			edits.push({
				start: webPorts.at,
				end,
				with: exposeAt === undefined ? [...rest, ...expose] : rest
			});
		} else {
			edits.push({ start: webItem.start, end: webItem.end, with: [] });
			if (exposeAt === undefined) edits.push({ start: svc.end, end: svc.end, with: expose });
		}
		if (exposeAt !== undefined) {
			const listed = listItems(lines, exposeAt).some(
				(i) => containerPort(i.text)?.port === web.port
			);
			const ip = ' '.repeat(lines[exposeAt].indent + 2);
			if (!listed)
				edits.push({ start: exposeAt + 1, end: exposeAt + 1, with: [`${ip}- '${web.port}'`] });
		}
	}
	const out = lines.map((l) => l.text);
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
					return at === undefined ? [] : [[s.name, unquote(valueOf(lines[at]))]];
				})
			),
			web,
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

/**
 * What the file asks of the server, per service: root, the server's network, process or IPC
 * namespace, privileges, devices, the Docker socket and folders of the server. Read from the text
 * as written, so it can be shown before anything is installed; the agent checks the resolved file
 * again (`docker compose config`) and refuses the blocked ones whatever this says.
 */
export function reviewCompose(yaml: string): ComposeFinding[] {
	const lines = toLines(yaml);
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return [];
	const out: ComposeFinding[] = [];
	for (const [service, at] of children(lines, top, blockEnd(lines, top, 0))) {
		const end = blockEnd(lines, at, lines[at].indent);
		const keys = children(lines, at, end);
		const value = (key: string): string | null => {
			const i = keys.get(key);
			return i === undefined ? null : unquote(valueOf(lines[i]));
		};
		const items = (key: string): string[] => {
			const i = keys.get(key);
			return i === undefined ? [] : listItems(lines, i).map((x) => x.text);
		};
		const add = (code: ComposeFinding['code'], blocked: boolean, detail = '') =>
			out.push({ code, service, detail, blocked });
		const user = value('user');
		if (user === null || user === '') add('image_user', false);
		else if (/^(root|0)(:.*)?$/.test(user)) add('root', false, user);
		if (value('privileged') === 'true') add('privileged', true);
		if (value('network_mode') === 'host') add('host_network', true);
		if (value('pid') === 'host') add('host_pid', true);
		if (value('ipc') === 'host') add('host_ipc', true);
		if (value('userns_mode') === 'host') add('host_userns', true);
		const caps = items('cap_add').map(unquote);
		if (caps.length) add('cap_add', caps.some(isRootCap), caps.join(', '));
		const devices = items('devices').map((d) => unquote(d.split('\n')[0]));
		if (devices.length) add('devices', true, devices.join(', '));
		if (keys.has('device_cgroup_rules'))
			add('devices', true, items('device_cgroup_rules').map(unquote).join(', '));
		if (value('use_api_socket') === 'true') add('docker_socket', true, 'use_api_socket');
		const opts = items('security_opt').map(unquote);
		if (opts.length)
			add(
				'security_opt',
				opts.some((o) => /unconfined|disable/.test(o)),
				opts.join(', ')
			);
		for (const item of items('volumes')) {
			const long = /(?:^|\n)\s*source:\s*(.+)/.exec(item);
			const source = unquote(long ? long[1] : (unquote(item.split('\n')[0]).split(':')[0] ?? ''));
			if (source.includes('docker.sock')) add('docker_socket', true, source);
			else if (source.startsWith('/') || source.startsWith('~')) add('host_path', true, source);
			// `../` leaves the stack's folder: refused like any other folder of the server
			else if (source.startsWith('..')) add('host_path', true, source);
			else if (source.startsWith('.')) add('project_path', false, source);
		}
	}
	// a volume, secret or config defined at the top can stand for a folder or file of the server too
	const outside = /^['"]?(\/|~|\.\.)/;
	for (const section of ['volumes', 'secrets', 'configs']) {
		const start = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === section);
		if (start < 0) continue;
		const key = section === 'volumes' ? 'device' : 'file';
		for (const [name, at] of children(lines, start, blockEnd(lines, start, 0))) {
			const block = lines
				.slice(at, blockEnd(lines, at, lines[at].indent))
				.filter((l) => !l.blank)
				.map((l) => l.text.replace(/\s+#.*$/, ''))
				.join('\n');
			const path = new RegExp(`(?:^|[\\s{,])['"]?${key}['"]?:\\s*([^\\n,}]+)`)
				.exec(block)?.[1]
				.trim();
			if (path && outside.test(path))
				out.push({ code: 'host_path', service: name, detail: unquote(path), blocked: true });
		}
	}
	return out;
}

/**
 * The file with the `image:` of each pinned service replaced by its digest reference
 * (`repo@sha256:…`); comments and every other line stay. A service without a pin keeps its line.
 * A pinned service without an `image:` line of its own (it comes from a `<<: *anchor` merge or an
 * `extends`, or the service only builds) gets one: a key of its own wins over both. `missed`: the
 * services of the file it could not pin (written on one line as `web: *base` or `web: {…}`); a
 * caller stops on them rather than start the tag's image (review). A pin for a service the file
 * does not have changes nothing: compose makes no container for it.
 */
export function pinImages(
	yaml: string,
	pins: Readonly<Record<string, string>>
): { yaml: string; missed: string[] } {
	const lines = toLines(yaml);
	const top = lines.findIndex((l) => !l.blank && l.indent === 0 && keyOf(l) === 'services');
	if (top < 0) return { yaml, missed: [] };
	const out: string[][] = lines.map((l) => [l.text]);
	const missed: string[] = [];
	for (const [service, at] of children(lines, top, blockEnd(lines, top, 0))) {
		const pin = pins[service];
		if (!pin) continue;
		const end = blockEnd(lines, at, lines[at].indent);
		const own = children(lines, at, end);
		const image = own.get('image');
		if (image !== undefined) {
			out[image] = [`${' '.repeat(lines[image].indent)}image: ${pin}`];
			continue;
		}
		// `web: *base` or `web: { … }`: nothing to add a key to
		if (valueOf(lines[at]) !== '') {
			missed.push(service);
			continue;
		}
		const first = lines.slice(at + 1, end).find((l) => !l.blank);
		const indent = first ? first.indent : lines[at].indent + 2;
		out[at] = [lines[at].text, `${' '.repeat(indent)}image: ${pin}`];
	}
	return { yaml: out.flat().join('\n'), missed };
}

/**
 * The image of each service as compose resolved the file (`docker compose config --format json`):
 * anchors, `extends`, quotes and variables as compose itself reads them.
 */
export function resolvedImages(config: string): Record<string, string | null> {
	const parsed = JSON.parse(config) as { services?: Record<string, { image?: unknown }> };
	return Object.fromEntries(
		Object.entries(parsed.services ?? {}).map(([name, s]) => [
			name,
			typeof s.image === 'string' ? s.image : null
		])
	);
}

/** The services of a resolved file whose tag is asked for at the registry (or built) at each start. */
export function pullsAnew(config: string): Set<string> {
	const parsed = JSON.parse(config) as { services?: Record<string, { pull_policy?: unknown }> };
	const stays = [undefined, 'missing', 'if_not_present', 'never'] as unknown[];
	return new Set(
		Object.entries(parsed.services ?? {})
			.filter(([, s]) => !stays.includes(s.pull_policy))
			.map(([name]) => name)
	);
}

/**
 * The services of a resolved file that do not run their pin. Review: the line reader of
 * `pinImages` can miss a way of writing YAML; what compose resolves is what will run, so a pinned
 * file is checked against it before anything is made from it.
 */
export const notPinned = (
	resolved: Readonly<Record<string, string | null>>,
	pins: Readonly<Record<string, string>>
): string[] =>
	Object.entries(pins)
		.filter(([service, pin]) => pin && service in resolved && resolved[service] !== pin)
		.map(([service]) => service);
