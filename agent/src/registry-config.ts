// Reads an image's config (exposed ports, volumes, platforms) from its registry without
// pulling it: the OCI distribution API, anonymous pull tokens. Only well-known public registries are
// contacted, so an image name can never make the agent (root) call an internal address.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

export type ImageConfig = {
	/** False when the image has no build for this server's architecture. */
	supported: boolean;
	architectures: string[];
	/** The default command is a bare shell, which ends at once without a terminal (alpine, ubuntu). */
	shellOnly: boolean;
	ports: { port: number; proto: 'tcp' | 'udp' }[];
	volumes: string[];
};
type EngineConfig = {
	Entrypoint?: string[] | null;
	Cmd?: string[] | null;
	ExposedPorts?: Record<string, unknown> | null;
	Volumes?: Record<string, unknown> | null;
};
type Fetch = (
	url: string,
	headers: Record<string, string>,
	method?: 'GET' | 'HEAD'
) => Promise<Response>;

/** Registry host in an image name → API host. lscr.io only redirects to ghcr.io. */
const REGISTRIES: Record<string, string> = {
	'docker.io': 'registry-1.docker.io',
	'index.docker.io': 'registry-1.docker.io',
	'ghcr.io': 'ghcr.io',
	'lscr.io': 'ghcr.io',
	'quay.io': 'quay.io',
	'mcr.microsoft.com': 'mcr.microsoft.com',
	'gcr.io': 'gcr.io',
	'public.ecr.aws': 'public.ecr.aws',
	'registry.gitlab.com': 'registry.gitlab.com'
};
const TOKEN_HOSTS = new Set([...Object.values(REGISTRIES), 'auth.docker.io', 'gitlab.com']);
const MAX_JSON = 4 * 1024 * 1024;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const MANIFESTS = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');

/** "nginx:1.27" → API host, repository and tag/digest; null for a registry that is not on the list. */
export function parseImageRef(
	image: string
): { host: string; repo: string; reference: string } | null {
	const [path = '', digest] = image.split('@');
	const colon = path.lastIndexOf(':');
	const tagged = colon > path.lastIndexOf('/');
	const name = tagged ? path.slice(0, colon) : path;
	const tag = tagged ? path.slice(colon + 1) : 'latest';
	const first = name.split('/')[0] ?? '';
	const hasHost = name.includes('/') && (/[.:]/.test(first) || first === 'localhost');
	const registry = hasHost ? first : 'docker.io';
	const host = Object.hasOwn(REGISTRIES, registry) ? REGISTRIES[registry] : undefined;
	if (!host) return null;
	let repo = hasHost ? name.slice(first.length + 1) : name;
	if (host === 'registry-1.docker.io' && !repo.includes('/')) repo = `library/${repo}`;
	// every path segment starts and ends with a letter or digit, so ".." cannot leave /v2/
	if (!repo.split('/').every((x) => /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(x))) return null;
	const reference = digest ?? tag;
	if (!DIGEST.test(reference) && !/^\w[\w.-]{0,127}$/.test(reference)) return null;
	return { host, repo, reference };
}

/** The fields the create form needs from an image's `config` object (registry and engine agree). */
export function readConfig(
	c: EngineConfig | null | undefined
): Pick<ImageConfig, 'shellOnly' | 'ports' | 'volumes'> {
	const ports: ImageConfig['ports'] = [];
	for (const key of Object.keys(c?.ExposedPorts ?? {})) {
		const m = /^(\d{1,5})(?:\/(tcp|udp))?$/.exec(key);
		if (m) ports.push({ port: Number(m[1]), proto: m[2] === 'udp' ? 'udp' : 'tcp' });
	}
	const cmd = c?.Cmd ?? [];
	const shellOnly =
		!c?.Entrypoint?.length &&
		cmd.length === 1 &&
		/^(?:\/(?:usr\/)?bin\/)?(?:ba|a|da|z)?sh$/.test(cmd[0] ?? '');
	return { shellOnly, ports, volumes: Object.keys(c?.Volumes ?? {}) };
}

async function body<T>(r: Response): Promise<T> {
	const text = await r.text();
	if (text.length > MAX_JSON) throw new AgentError('exec_failed', 'registry answer too large');
	return JSON.parse(text) as T;
}

async function pullToken(challenge: string, repo: string, get: Fetch): Promise<string> {
	const part = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(challenge)?.[1];
	const realm = new URL(part('realm') ?? 'invalid:');
	if (realm.protocol !== 'https:' || !TOKEN_HOSTS.has(realm.host))
		throw new AgentError('forbidden', 'unexpected registry token address');
	const service = part('service');
	if (service) realm.searchParams.set('service', service);
	realm.searchParams.set('scope', `repository:${repo}:pull`);
	const r = await get(realm.href, {});
	if (!r.ok) throw new AgentError('not_found', `registry token: HTTP ${r.status}`);
	const t = await body<{ token?: string; access_token?: string }>(r);
	return t.token ?? t.access_token ?? '';
}

export async function registryConfig(
	image: string,
	arch: string,
	get: Fetch
): Promise<ImageConfig> {
	const ref = parseImageRef(image);
	if (!ref) throw new AgentError('bad_request', 'this registry is not supported');
	const base = `https://${ref.host}/v2/${ref.repo}`;
	let auth: Record<string, string> = {};
	const load = async <T>(path: string): Promise<T> => {
		const headers = { accept: MANIFESTS };
		let r = await get(`${base}${path}`, { ...headers, ...auth });
		const challenge = r.headers.get('www-authenticate');
		if (r.status === 401 && !auth.authorization && challenge?.startsWith('Bearer')) {
			auth = { authorization: `Bearer ${await pullToken(challenge, ref.repo, get)}` };
			r = await get(`${base}${path}`, { ...headers, ...auth });
		}
		// registries answer 401/403 for a repository that does not exist or is private
		if ([401, 403, 404].includes(r.status)) throw new AgentError('not_found', 'image not found');
		if (!r.ok) throw new AgentError('exec_failed', `registry: HTTP ${r.status}`);
		return body<T>(r);
	};
	const digest = (d: string | undefined): string => {
		if (!d || !DIGEST.test(d)) throw new AgentError('exec_failed', 'unexpected registry answer');
		return d;
	};
	type Manifest = {
		config?: { digest?: string };
		manifests?: { digest?: string; platform?: { os?: string; architecture?: string } }[];
	};
	let manifest = await load<Manifest>(`/manifests/${ref.reference}`);
	let architectures: string[] = [];
	if (manifest.manifests) {
		// attestation entries carry the platform "unknown/unknown"
		const linux = manifest.manifests.filter((x) => x.platform?.os === 'linux');
		architectures = [...new Set(linux.map((x) => x.platform?.architecture ?? ''))].filter(Boolean);
		const own = linux.find((x) => x.platform?.architecture === arch);
		if (!own) return { supported: false, architectures, shellOnly: false, ports: [], volumes: [] };
		manifest = await load<Manifest>(`/manifests/${digest(own.digest)}`);
	}
	const blob = await load<{ architecture?: string; config?: EngineConfig }>(
		`/blobs/${digest(manifest.config?.digest)}`
	);
	if (architectures.length === 0 && blob.architecture) architectures = [blob.architecture];
	return {
		supported: architectures.length === 0 || architectures.includes(arch),
		architectures,
		...readConfig(blob.config)
	};
}

/**
 * The digest the registry gives for an image's tag now (the index for a multi-platform image, as
 * `RepoDigests` records it after a pull), from a HEAD request: registries do not count it as a pull,
 * and nothing but headers travels. Null for a registry that is not on the list.
 */
export async function registryDigest(image: string, get: Fetch): Promise<string | null> {
	const ref = parseImageRef(image);
	if (!ref) return null;
	if (DIGEST.test(ref.reference)) return ref.reference;
	const url = `https://${ref.host}/v2/${ref.repo}/manifests/${ref.reference}`;
	const headers = { accept: MANIFESTS };
	let r = await get(url, headers, 'HEAD');
	const challenge = r.headers.get('www-authenticate');
	if (r.status === 401 && challenge?.startsWith('Bearer'))
		r = await get(
			url,
			{ ...headers, authorization: `Bearer ${await pullToken(challenge, ref.repo, get)}` },
			'HEAD'
		);
	if ([401, 403, 404].includes(r.status)) throw new AgentError('not_found', 'image not found');
	if (!r.ok) throw new AgentError('exec_failed', `registry: HTTP ${r.status}`);
	const digest = r.headers.get('docker-content-digest') ?? '';
	if (!DIGEST.test(digest)) throw new AgentError('exec_failed', 'registry gave no digest');
	return digest;
}
