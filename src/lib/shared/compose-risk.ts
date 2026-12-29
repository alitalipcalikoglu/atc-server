// What a Compose file may not ask for, read the same way by the panel (before anything is installed)
// and by the agent (on the resolved file). Pure: no file is read here.
//
// The settings Compose knows are listed, and one that is not on a list is refused by its name. A
// list of what is dangerous was the other way round: every setting a newer Compose brought passed
// unread, among them a kind of service that starts a program on the server instead of a container.
// The lists follow the Compose specification (compose-spec.json, 2026-12).

/** Capabilities that make a container root on the server. */
const ROOT_CAPS =
	/^(CAP_)?(ALL|SYS_ADMIN|SYS_PTRACE|SYS_MODULE|SYS_RAWIO|DAC_READ_SEARCH|BPF|PERFMON)$/i;
export const isRootCap = (cap: string): boolean => ROOT_CAPS.test(cap);

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

/** What a container is made from: the settings a hook that runs before the start has too. */
const CONTAINER_KEYS = words(`
	annotations blkio_config cap_add cap_drop cgroup cgroup_parent command configs cpu_count
	cpu_percent cpu_period cpu_quota cpu_rt_period cpu_rt_runtime cpu_shares cpus cpuset
	credential_spec device_cgroup_rules devices dns dns_opt dns_search domainname entrypoint env_file
	environment extra_hosts gpus group_add hostname image init ipc isolation label_file labels logging
	mac_address mem_limit mem_reservation mem_swappiness memswap_limit models network_mode networks
	oom_kill_disable oom_score_adj pid pids_limit platform privileged pull_policy pull_refresh_after
	read_only runtime secrets security_opt shm_size stop_grace_period stop_signal storage_opt sysctls
	tmpfs ulimits umask use_api_socket user userns_mode uts volumes volumes_from working_dir
`);
/** A service, and a job (which is a service that runs to its end). */
export const SERVICE_KEYS: ReadonlySet<string> = new Set([
	...CONTAINER_KEYS,
	...words(`
		attach build container_name depends_on deploy develop expose extends external_links healthcheck
		links ports post_start pre_start pre_stop profiles provider restart scale stdin_open triggers tty
	`)
]);
const HOOK_KEYS: ReadonlySet<string> = new Set([...CONTAINER_KEYS, 'per_replica']);
const BUILD_KEYS = words(`
	additional_contexts args cache_from cache_to context dockerfile dockerfile_inline entitlements
	extra_hosts isolation labels network no_cache no_cache_filter platforms privileged provenance pull
	sbom secrets shm_size ssh tags target ulimits
`);
const TOP_KEYS = words(
	'configs include jobs models name networks secrets services version volumes'
);

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const filled = (v: unknown): boolean =>
	Array.isArray(v)
		? v.length > 0
		: typeof v === 'object' && v !== null
			? Object.keys(v).length > 0
			: !!v;
/** A setting of the file, or one of somebody's own (`x-…`), which Compose does not read. */
const unknownKeys = (o: Dict, known: ReadonlySet<string>): string[] =>
	Object.keys(o).filter((k) => !known.has(k) && !k.startsWith('x-'));

/** `path` as seen from `base`, with `.` and `..` taken out: Compose leaves them in, the engine follows them. */
export function resolveIn(base: string, path: string): string {
	const parts: string[] = [];
	for (const part of (path.startsWith('/') ? path : `${base}/${path}`).split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return `/${parts.join('/')}`;
}

/** A database volume of the panel: `atc-db-<id>-data` and what a change of version puts beside it. */
export const isPanelVolume = (name: string): boolean =>
	name.startsWith('atc-db-') && !name.includes('_');

/** The folders a file may name: in the project, or not a path of the server at all. */
type Bounds = { inside: (path: string) => boolean; outside: (path: unknown) => path is string };

/** What a volume defined at the top of the file reaches on the server. */
function volumeDangers(name: string, raw: unknown, { inside, outside }: Bounds): string[] {
	const out: string[] = [];
	const v = dict(raw);
	const real = typeof v.name === 'string' ? v.name : v.external ? name : null;
	if (real !== null && isPanelVolume(real))
		out.push(`volume ${name}: a database of the panel (${real})`);
	const opts = dict(v.driver_opts);
	const type = typeof opts.type === 'string' ? opts.type.toLowerCase() : '';
	const o = typeof opts.o === 'string' ? opts.o : '';
	const device = opts.device;
	// an overlay is put together from folders named in its options
	if (/(?:lowerdir|upperdir|workdir)=/.test(o)) {
		out.push(`volume ${name}: overlay of server folders`);
		return out;
	}
	// a folder of the server under another name: it has to be written in full, and be in the
	// project. A relative one is resolved by whoever mounts it, from a folder nobody chose.
	const folder =
		type === 'none' || /(^|,)r?bind(,|$)/.test(o) || (type === '' && device !== undefined);
	if (folder) {
		if (typeof device !== 'string' || !device.startsWith('/') || !inside(device))
			out.push(`volume ${name}: outside the project (${String(device)})`);
	} else if (type === 'nfs' || type === 'nfs4') {
		if (typeof device !== 'string' || !device.startsWith(':'))
			out.push(`volume ${name}: an NFS device is written :/folder (${String(device)})`);
	} else if (type === 'cifs') {
		if (typeof device !== 'string' || !device.startsWith('//'))
			out.push(`volume ${name}: a CIFS device is written //server/share (${String(device)})`);
	} else if (type !== '' && type !== 'tmpfs' && (v.driver === undefined || v.driver === 'local')) {
		// a disk or a partition of the server, or a kind of mount nobody here knows
		out.push(`volume ${name}: device of type ${type}`);
	} else if (outside(device)) out.push(`volume ${name}: outside the project (${device})`);
	return out;
}

/**
 * Root-equivalent settings a user's Compose file is not allowed to use, and settings nobody here
 * knows. Input: `docker compose config --format json`.
 */
export function composeDangers(config: unknown, projectDir: string): string[] {
	const out: string[] = [];
	const top = dict(config);
	const root = projectDir.replace(/\/+$/, '') + '/';
	const inside = (path: string): boolean => (resolveIn(root, path) + '/').startsWith(root);
	// a path of the server (not a named volume, an address or an image) that is not in the project
	const outside = (path: unknown): path is string =>
		typeof path === 'string' && (path.startsWith('/') || path.startsWith('.')) && !inside(path);
	const paths = (v: unknown): unknown[] =>
		list(v).map((f) => (typeof f === 'object' && f !== null ? (f as { path?: unknown }).path : f));

	/** What gives a container the server: the same for a service, a job and a hook of its own. */
	const container = (name: string, c: Dict): void => {
		if (c.privileged) out.push(`${name}: privileged`);
		// the server's own, or those of a container that is not part of this file
		for (const key of ['pid', 'network_mode', 'ipc']) {
			const v = c[key];
			if (v === 'host' || (typeof v === 'string' && v.startsWith('container:')))
				out.push(`${name}: ${key}: ${v.split(':')[0]}`);
		}
		// files Compose reads as root and hands to the container
		for (const key of ['env_file', 'label_file'])
			for (const f of paths(c[key]))
				if (outside(f)) out.push(`${name}: ${key} outside the project (${f})`);
		if (c.userns_mode === 'host') out.push(`${name}: userns_mode: host`);
		if (list(c.cap_add).some((cap) => typeof cap === 'string' && isRootCap(cap)))
			out.push(`${name}: cap_add`);
		if (filled(c.devices)) out.push(`${name}: devices`);
		// a group of its own choosing lies outside the limits and the memory watch of the server
		if (c.cgroup_parent) out.push(`${name}: cgroup_parent`);
		if (filled(c.device_cgroup_rules)) out.push(`${name}: device_cgroup_rules`);
		if (c.use_api_socket) out.push(`${name}: use_api_socket`);
		// what another container has mounted (the Docker socket, folders of the server)
		if (list(c.volumes_from).some((v) => typeof v === 'string' && v.startsWith('container:')))
			out.push(`${name}: volumes_from: container`);
		if (list(c.security_opt).some((o) => typeof o === 'string' && /unconfined|disable/.test(o)))
			out.push(`${name}: security_opt`);
		for (const v of list(c.volumes)) {
			const m =
				typeof v === 'string'
					? {
							type: v.startsWith('/') || v.startsWith('.') ? 'bind' : 'volume',
							source: v.split(':')[0]
						}
					: (dict(v) as { type?: string; source?: string });
			if (m.type === 'bind' && m.source) {
				if (m.source.includes('docker.sock')) out.push(`${name}: mounts the docker socket`);
				else if (!inside(m.source))
					out.push(`${name}: bind mount outside the project (${m.source})`);
			}
		}
	};

	/** The image is built as root, by a builder that can be given more than a container gets. */
	const build = (name: string, raw: unknown): void => {
		const b = typeof raw === 'string' ? { context: raw } : dict(raw);
		for (const key of unknownKeys(b, BUILD_KEYS))
			out.push(`${name}: build: unknown setting ${key}`);
		const context = typeof b.context === 'string' ? b.context : '.';
		for (const c of [context, ...Object.values(dict(b.additional_contexts))])
			if (outside(c)) out.push(`${name}: build context outside the project (${c})`);
		const file = b.dockerfile;
		if (
			typeof file === 'string' &&
			!outside(context) &&
			!inside(resolveIn(resolveIn(root, context), file))
		)
			out.push(`${name}: dockerfile outside the project (${file})`);
		if (b.privileged) out.push(`${name}: build: privileged`);
		if (filled(b.entitlements)) out.push(`${name}: build: entitlements`);
		if (
			b.network === 'host' ||
			(typeof b.network === 'string' && b.network.startsWith('container:'))
		)
			out.push(`${name}: build: network: ${b.network.split(':')[0]}`);
		// the keys and the agent of whoever runs Compose: here that is root
		if (filled(b.ssh)) out.push(`${name}: build: ssh`);
		// a cache kept in a folder is read and written as root
		for (const entry of [...list(b.cache_from), ...list(b.cache_to)]) {
			if (typeof entry !== 'string' || !/(^|,)type=local(,|$)/.test(entry)) continue;
			const folder = /(?:^|,)(?:src|dest)=([^,]*)/.exec(entry)?.[1];
			if (!folder || !inside(folder))
				out.push(`${name}: build: cache outside the project (${entry})`);
		}
	};

	const workload = (name: string, raw: unknown): void => {
		const svc = dict(raw);
		for (const key of unknownKeys(svc, SERVICE_KEYS)) out.push(`${name}: unknown setting ${key}`);
		// no container at all: a program of the server, started by whoever runs Compose
		if (svc.provider !== undefined) out.push(`${name}: provider`);
		container(name, svc);
		// the names of the panel's databases: the memory watch ends those last
		if (typeof svc.container_name === 'string' && svc.container_name.startsWith('atc-db-'))
			out.push(`${name}: container_name: a database of the panel (${svc.container_name})`);
		if (svc.build !== undefined && svc.build !== null) build(name, svc.build);
		for (const hook of ['post_start', 'pre_stop'])
			if (list(svc[hook]).some((h) => dict(h).privileged)) out.push(`${name}: ${hook}: privileged`);
		// a container of its own, with every setting a service has
		for (const h of list(svc.pre_start)) {
			const hook = dict(h);
			for (const key of unknownKeys(hook, HOOK_KEYS))
				out.push(`${name}: pre_start: unknown setting ${key}`);
			container(`${name}: pre_start`, hook);
		}
	};

	// the name Compose makes from project and service (`atc` and `db-shop` do it too)
	const project = typeof top.name === 'string' ? top.name : '';
	for (const name of [...Object.keys(dict(top.services)), ...Object.keys(dict(top.jobs))])
		if (`${project}-${name}-`.startsWith('atc-db-'))
			out.push(`${name}: named like a database of the panel (${project}-${name})`);
	for (const key of unknownKeys(top, TOP_KEYS))
		out.push(`unknown setting at the top of the file: ${key}`);
	for (const [name, svc] of Object.entries(dict(top.services))) workload(name, svc);
	for (const [name, job] of Object.entries(dict(top.jobs))) workload(`job ${name}`, job);

	// the same folders and files, reached through a definition at the top of the file
	for (const [name, raw] of Object.entries(dict(top.volumes)))
		out.push(...volumeDangers(name, raw, { inside, outside }));
	for (const [name, raw] of Object.entries(dict(top.networks))) {
		const n = dict(raw);
		const real = typeof n.name === 'string' ? n.name : n.external ? name : null;
		// the same network `network_mode: host` asks for, under the name of a network of the file
		if (real === 'host' || real?.startsWith('container:') || n.driver === 'host')
			out.push(`network ${name}: the network of the server`);
	}
	for (const section of ['secrets', 'configs'])
		for (const [name, raw] of Object.entries(dict(top[section]))) {
			const file = dict(raw).file;
			if (outside(file)) out.push(`${section} ${name}: outside the project (${file})`);
		}
	return out;
}

/**
 * What a file takes from outside itself and is not refused: shown before it is installed. A name
 * written out counts too: Compose uses the volume or network of another stack that is called so,
 * with no more than a warning in its log, whether or not the file says `external`.
 */
export type ComposeOutside = { kind: 'volume' | 'network'; key: string; name: string };
/** The network of the panel, which every stack may join. */
export const PANEL_NETWORK = 'atc';
export function composeOutside(config: unknown): ComposeOutside[] {
	const top = dict(config);
	const found: ComposeOutside[] = [];
	for (const kind of ['volume', 'network'] as const)
		for (const [key, raw] of Object.entries(dict(top[`${kind}s`]))) {
			const v = dict(raw);
			const name = typeof v.name === 'string' ? v.name : key;
			// what Compose itself calls the ones of a stack (a resolved file has every name)
			const own = typeof top.name === 'string' && name === `${top.name}_${key}`;
			if (!v.external && (v.name === undefined || own)) continue;
			if (kind === 'network' && name === PANEL_NETWORK) continue;
			found.push({ kind, key, name });
		}
	return found;
}
