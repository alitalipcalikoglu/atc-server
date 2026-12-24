// What a Compose file asks of the server, shown before it is installed: the settings the agent
// refuses and the ones an admin should know of. The rules are the agent's own (compose-risk.ts),
// applied to the file as Compose resolves it; the agent resolves it in a folder of its own, with
// nothing started. Where it cannot be asked, the file is read as it is written, and what cannot be
// known that way (another file taken in, a variable where a path stands) is said to be unread
// instead of being passed over: the old reader went by lines and saw neither `web: {privileged:
// true}` nor a setting that came through an anchor (audit 2026-12-23).
import { createHash } from 'node:crypto';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { fake } from '#lib/server/fake.js';
import { composeDangers, composeOutside, isRootCap } from '#lib/shared/compose-risk.js';
import { parseCompose } from '#lib/shared/compose-raw.js';
import type { ComposeFinding } from '#lib/store.js';

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : {};
const list = (v: unknown): unknown[] =>
	Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
const texts = (v: unknown): string[] =>
	list(v).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));

/** The name findings about the file as a whole go by. */
const FILE = 'compose.yaml';

/** A refusal of the agent that has a line of its own in the review. */
const CODES: [RegExp, ComposeFinding['code']][] = [
	[/^privileged$/, 'privileged'],
	[/^network_mode: /, 'host_network'],
	[/^pid: /, 'host_pid'],
	[/^ipc: /, 'host_ipc'],
	[/^userns_mode: host$/, 'host_userns'],
	[/^cap_add$/, 'cap_add'],
	[/^devices$|^device_cgroup_rules$/, 'devices'],
	[/^security_opt$/, 'security_opt'],
	[/^mounts the docker socket$|^use_api_socket$/, 'docker_socket'],
	[/outside the project \((.*)\)$/, 'host_path']
];

/** The source of a mount as written, short or long. */
const mountOf = (v: unknown): { bind: boolean; source: string } => {
	if (typeof v === 'string') {
		const source = v.split(':')[0] ?? '';
		return { bind: /^[./~]/.test(source), source };
	}
	const m = dict(v);
	return { bind: m.type === 'bind', source: typeof m.source === 'string' ? m.source : '' };
};

/**
 * The findings of a Compose file given as an object: the resolved one (`dir`: the folder it was
 * resolved in), or one document of the file as written.
 */
export function findingsOf(config: unknown, dir: string): ComposeFinding[] {
	const top = dict(config);
	const root = dir.replace(/\/+$/, '');
	const shown = (path: string): string =>
		path === root ? '.' : path.startsWith(`${root}/`) ? `./${path.slice(root.length + 1)}` : path;
	const services = { ...dict(top.services) };
	for (const [name, job] of Object.entries(dict(top.jobs))) services[`job ${name}`] = job;
	const out: ComposeFinding[] = [];
	const detail: Partial<Record<ComposeFinding['code'], (svc: Dict) => string>> = {
		cap_add: (svc) => texts(svc.cap_add).join(', '),
		devices: (svc) =>
			[...list(svc.devices), ...list(svc.device_cgroup_rules)]
				.map((d) => {
					const source = typeof d === 'string' ? d : dict(d).source;
					return typeof source === 'string' ? source : JSON.stringify(d);
				})
				.join(', '),
		security_opt: (svc) => texts(svc.security_opt).join(', ')
	};
	for (const danger of composeDangers(config, root)) {
		const cut = danger.indexOf(': ');
		const head = cut < 0 ? '' : danger.slice(0, cut);
		const named = /^(volume|network|secrets|configs) (.+)$/.exec(head);
		const known = head in services || named !== null;
		const service = named ? named[2] : known ? head : FILE;
		const rest = known ? danger.slice(cut + 2) : danger;
		const hit = CODES.map(([re, code]) => ({ code, m: re.exec(rest) })).find((c) => c.m);
		if (!hit?.m) out.push({ code: 'refused', service, detail: rest, blocked: true });
		else
			out.push({
				code: hit.code,
				service,
				detail:
					hit.code === 'host_path'
						? (hit.m[1] ?? '')
						: hit.code === 'docker_socket'
							? rest === 'use_api_socket'
								? rest
								: (list(dict(services[service]).volumes)
										.map((v) => mountOf(v).source)
										.find((s) => s.includes('docker.sock')) ?? '')
							: (detail[hit.code]?.(dict(services[service])) ?? ''),
				blocked: true
			});
	}
	// what is allowed and worth knowing
	const loose: string[] = [];
	for (const [service, raw] of Object.entries(services)) {
		const svc = dict(raw);
		const has = (code: ComposeFinding['code']): boolean =>
			out.some((f) => f.service === service && f.code === code);
		const add = (code: ComposeFinding['code'], text = ''): void => {
			out.push({ code, service, detail: text, blocked: false });
		};
		const user = typeof svc.user === 'string' || typeof svc.user === 'number' ? `${svc.user}` : '';
		if (svc.provider === undefined) {
			if (user === '') add('image_user');
			else if (/^(root|0)(:.*)?$/.test(user)) add('root', user);
		}
		const caps = texts(svc.cap_add);
		if (caps.length && !caps.some(isRootCap)) add('cap_add', caps.join(', '));
		if (list(svc.security_opt).length && !has('security_opt'))
			add('security_opt', texts(svc.security_opt).join(', '));
		for (const v of list(svc.volumes)) {
			const mount = mountOf(v);
			if (!mount.bind || !mount.source || mount.source.includes('docker.sock')) continue;
			const inside = !out.some(
				(f) => f.service === service && f.code === 'host_path' && f.detail === mount.source
			);
			if (inside) add('project_path', shown(mount.source));
		}
		if (typeof svc.image === 'string' && svc.image && !svc.image.includes('@sha256:'))
			loose.push(svc.image);
	}
	for (const o of composeOutside(config))
		out.push({ code: 'outside', service: o.key, detail: o.name, blocked: false });
	if (loose.length)
		out.push({
			code: 'image_tag',
			service: FILE,
			detail: [...new Set(loose)].join(', '),
			blocked: false
		});
	return out;
}

/** The settings of a service a variable in which decides what the service may do. */
const DECIDING = [
	'privileged',
	'network_mode',
	'pid',
	'ipc',
	'userns_mode',
	'cap_add',
	'devices',
	'security_opt',
	'volumes',
	'volumes_from',
	'env_file',
	'build',
	'user'
];

/**
 * The review of a file as it is written, without Compose: its anchors and merges are resolved, and
 * a setting is found whichever way it is written. What only Compose can resolve is named as unread.
 */
export function reviewText(yaml: string): ComposeFinding[] {
	const { docs, error } = parseCompose(yaml);
	if (error !== null) return [{ code: 'unreadable', service: FILE, detail: error, blocked: false }];
	const out: ComposeFinding[] = [];
	const unread = (service: string, what: string): void => {
		out.push({ code: 'unreadable', service, detail: what, blocked: false });
	};
	for (const doc of docs) {
		out.push(...findingsOf(doc, '/stack'));
		const top = dict(doc);
		if (list(top.include).length) unread(FILE, 'include');
		for (const [service, raw] of Object.entries({ ...dict(top.services), ...dict(top.jobs) })) {
			const svc = dict(raw);
			if (svc.extends !== undefined && svc.extends !== null) unread(service, 'extends');
			const vars = DECIDING.filter((key) => JSON.stringify(svc[key] ?? '').includes('$'));
			if (vars.length) unread(service, vars.join(', '));
		}
	}
	return out;
}

// ---- through the agent -------------------------------------------------------------------------

const hashOf = (compose: string): string => createHash('sha256').update(compose).digest('hex');
/** Reviews the agent has made, by the file's hash: a template is reviewed once, not at every page. */
const reviews = new Map<string, ComposeFinding[]>();
const REVIEWS_MAX = 300;

/** The review of a file: the agent's when it has made one, the reading of the text until then. */
export function reviewOf(compose: string): ComposeFinding[] {
	return reviews.get(hashOf(compose)) ?? reviewText(compose);
}

/**
 * Asks the agent to resolve the file (`env`: the values its variables get) and keeps the review.
 * Nothing is kept when it cannot be asked: the reading of the text stands.
 */
export async function learnReview(
	compose: string,
	env: string,
	via: AgentLike = agent
): Promise<ComposeFinding[]> {
	const key = hashOf(compose);
	const known = reviews.get(key);
	if (known) return known;
	if (fake() && via === agent) return reviewText(compose);
	const r = await via.call('docker.compose.review', { yaml: compose, env }, { timeoutMs: 90_000 });
	let found: ComposeFinding[];
	if (r.resolved !== null) found = findingsOf(JSON.parse(r.resolved), r.dir);
	else {
		// not resolved: what it was refused for, why it could not be read, and the text as it is
		found = [
			...r.raw.map((d) => ({ code: 'refused' as const, service: FILE, detail: d, blocked: true })),
			...(r.error === null
				? []
				: [{ code: 'unreadable' as const, service: FILE, detail: r.error, blocked: false }]),
			...reviewText(compose).filter((f) => f.code !== 'unreadable')
		];
	}
	if (reviews.size >= REVIEWS_MAX) reviews.delete(reviews.keys().next().value ?? '');
	reviews.set(key, found);
	return found;
}

/** Test hook. */
export const forgetReviews = (): void => reviews.clear();
