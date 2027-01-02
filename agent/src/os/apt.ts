// apt and dpkg: the package manager of the Debian family.
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PHP_VERSION_IDS } from '../../../src/lib/shared/php.ts';
import { exec } from '../exec.ts';
import { forget, followDetached, readState, startDetached } from '../detached.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { osRelease } from './release.ts';
import type { KeptBack, PackageManager, PackageUpdate, Platform, Step } from './types.ts';
import { LINE_PIECE } from '../lines.ts';

/** debconf must not ask: nobody is there to answer. */
const env = { DEBIAN_FRONTEND: 'noninteractive' };
/** New configuration files where nobody touched the old one, the administrator's otherwise. */
const KEEP_CONFIG = [
	'-o',
	'Dpkg::Options::=--force-confdef',
	'-o',
	'Dpkg::Options::=--force-confold'
];
/** The daily patches may hold the lock for a moment. */
const WAIT_FOR_LOCK = ['-o', 'DPkg::Lock::Timeout=120'];

/** `dpkg-query -W -f '${Package}\t${db:Status-Status}\t${Version}\n'` → installed package versions. */
export function parseDpkgQuery(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split('\n')) {
		const [name, status, version] = line.split('\t');
		if (name && status === 'installed' && version) out.set(name, version.trim());
	}
	return out;
}

/** `apt-cache policy <pkg>…` → candidate version per package (null for "(none)" or unknown). */
export function parseAptPolicy(text: string): Map<string, string | null> {
	const out = new Map<string, string | null>();
	let current: string | null = null;
	for (const line of text.split('\n')) {
		const head = /^(\S+):$/.exec(line);
		if (head) {
			current = head[1]!;
			continue;
		}
		const cand = /^\s+Candidate:\s*(\S+)/.exec(line);
		if (cand && current) out.set(current, cand[1] === '(none)' ? null : cand[1]!);
	}
	return out;
}

/** `apt list --upgradable` → the waiting updates; the suite tells the security ones. */
export function parseAptList(text: string): PackageUpdate[] {
	const out: PackageUpdate[] = [];
	for (const line of text.split('\n')) {
		// name/suite candidate arch [upgradable from: current]
		const m = /^([^/\s]+)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from:\s*([^\]]+)\]/.exec(line);
		if (m)
			out.push({
				name: m[1]!,
				candidate: m[3]!,
				current: m[4]!.trim(),
				security: /-security/.test(m[2]!)
			});
	}
	return out;
}

/** The upgrade as a run of its own, and where it writes (detached.ts). */
export const UPGRADE_UNIT = 'atc-packages.service';
export const UPGRADE_LOG = '/run/atc-server/packages.log';
/**
 * Finishes what a dpkg that was cut off (a power cut, a kill, a full disk) left half configured.
 * Until then apt refuses every install and upgrade with "dpkg was interrupted, you must manually
 * run 'dpkg --configure -a'", and nothing in the panel did that. With nothing left over it does
 * nothing.
 */
export const REPAIR = [
	'/usr/bin/dpkg',
	'--configure',
	'-a',
	'--force-confdef',
	'--force-confold'
] as const;
export const upgradeArgs = (names: readonly string[] | undefined): string[] => [
	'-y',
	...KEEP_CONFIG,
	...WAIT_FOR_LOCK,
	// everything: with the packages an upgrade newly needs (a kernel, a library under a new name).
	// Plain `upgrade` left those out and said nothing; nothing is removed this way either
	...(names?.length ? ['install', ...names] : ['upgrade', '--with-new-pkgs'])
];

/** The names apt lists under "kept back", from the lines of its output. */
export function keptBackIn(lines: readonly string[]): string[] {
	const names: string[] = [];
	let inside = false;
	for (const line of lines) {
		if (/^The following packages have been kept back:/.test(line)) inside = true;
		else if (inside && /^\s+\S/.test(line)) names.push(...line.trim().split(/\s+/));
		else inside = false;
	}
	return [...new Set(names)];
}

/**
 * Why each of `names` was left as it is: held by the administrator, an upgrade that would remove
 * another package (never done from the panel), or held back by the distribution for now (a phased
 * update, a pin).
 */
export function keptBackReasons(
	names: readonly string[],
	held: readonly string[],
	simulated: string
): KeptBack[] {
	const removes = /^Remv /m.test(simulated);
	const wouldInstall = new Set(
		[...simulated.matchAll(/^Inst (\S+)/gm)].map((m) => m[1]).filter((n) => n !== undefined)
	);
	return names.map((name) => ({
		name,
		reason: held.includes(name)
			? 'held'
			: removes && wouldInstall.has(name)
				? 'removal'
				: 'deferred'
	}));
}

async function whyKeptBack(names: readonly string[]): Promise<KeptBack[]> {
	if (names.length === 0) return [];
	const held = await exec('apt-mark', ['showhold'], { timeoutMs: 30_000, env }).then(
		(r) => r.stdout.split('\n').filter(Boolean),
		() => []
	);
	const simulated = await exec('apt-get', ['-s', 'dist-upgrade'], {
		timeoutMs: 120_000,
		env,
		worker: true
	}).then(
		(r) => r.stdout,
		() => ''
	);
	return keptBackReasons(names, held, simulated);
}

export const apt: PackageManager = {
	name: 'apt',
	ownsFile: async (path) => {
		const r = await exec('dpkg-query', ['-S', path], { timeoutMs: 10_000, okCodes: [0, 1] }).catch(
			() => ({ code: 1 })
		);
		return r.code === 0;
	},
	refresh: async (step) => {
		if (step) await step('apt-get', ['update', '-qq'], { timeoutMs: 600_000, env });
		else await exec('apt-get', ['update', '-qq'], { timeoutMs: 300_000, worker: true, env });
	},
	// dpkg-query exits 1 when a name is unknown but still prints the rest
	installed: async (names) =>
		parseDpkgQuery(
			(
				await exec(
					'dpkg-query',
					['-W', '-f', '${Package}\t${db:Status-Status}\t${Version}\n', ...names],
					{ okCodes: [0, 1] }
				)
			).stdout
		),
	candidates: async (names) =>
		parseAptPolicy((await exec('apt-cache', ['policy', ...names], { timeoutMs: 60_000 })).stdout),
	updates: async () => parseAptList((await exec('apt', ['list', '--upgradable'])).stdout),
	// the lists of the repositories and the record of what is installed: an `apt-get update` renames
	// files into the first, every install and removal rewrites the second
	stamp: async () => {
		const at = await Promise.all(
			['/var/lib/apt/lists', '/var/lib/dpkg/status'].map((p) =>
				stat(p).then(
					(s) => `${s.mtimeMs}:${s.size}`,
					() => null
				)
			)
		);
		return at.includes(null) ? null : at.join(' ');
	},
	install: async (names, step, { recommended = true } = {}) => {
		// what a dpkg that was cut off left half done: apt refuses everything until it is finished
		await step(REPAIR[0], REPAIR.slice(1), { timeoutMs: 1_800_000, env }).catch(() => undefined);
		await step(
			'apt-get',
			[
				'install',
				'-y',
				'-qq',
				...(recommended ? [] : ['--no-install-recommends']),
				...WAIT_FOR_LOCK,
				...KEEP_CONFIG,
				...names
			],
			{ timeoutMs: 1_800_000, env }
		);
	},
	remove: async (names, step) => {
		await step('apt-get', ['purge', '-y', '-qq', ...WAIT_FOR_LOCK, ...names], {
			timeoutMs: 1_800_000,
			env
		});
	},
	upgrading: async () => (await readState(UPGRADE_UNIT)).state === 'running',
	upgrade: async (names, { onLine, signal, attach }) => {
		let upgraded = 0;
		let tail = '';
		const said: string[] = [];
		const now = await readState(UPGRADE_UNIT);
		if (attach) {
			if (now.state === 'none')
				throw new AgentError('not_found', 'there is no package upgrade to go on reading');
		} else {
			if (now.state === 'running')
				throw new AgentError('conflict', 'a package upgrade is already running');
			await startDetached(UPGRADE_UNIT, 'apt-get', upgradeArgs(names), {
				log: UPGRADE_LOG,
				env,
				before: [REPAIR],
				// behind the sites and databases for processor and disk, and no time limit: the repair
				// of an interrupted dpkg and a large upgrade both take what they take
				properties: ['Nice=19', 'CPUWeight=10', 'IOWeight=10', 'TimeoutStartSec=infinity']
			});
		}
		const end = await followDetached(UPGRADE_UNIT, UPGRADE_LOG, {
			after: attach?.after ?? 0,
			signal,
			lineMax: LINE_PIECE,
			onLine: (line, replayed) => {
				if (/^Unpacking /.test(line)) upgraded++;
				tail = (tail + line + '\n').slice(-4000);
				// the list of what is kept back comes before the work: its lines are few
				if (said.length < 2000) said.push(line);
				if (!replayed) onLine(line);
			}
		});
		// the reader left (the panel's connection, its patience): apt goes on to its end
		if (end === null)
			throw new AgentError('cancelled', 'the package upgrade goes on; nobody reads it any more');
		await forget(UPGRADE_UNIT);
		const code = end.code;
		if (code !== 0)
			throw new AgentError('exec_failed', `apt-get exited with ${code}`, { code, stderr: tail });
		return { upgraded, keptBack: names?.length ? [] : await whyKeptBack(keptBackIn(said)) };
	}
};

/** Docker ships as docker-ce from its own repository or as docker.io from the distribution. */
export const DEBIAN_PACKAGE_NAMES: Platform['packageNames'] = {
	caddy: ['caddy'],
	docker: ['docker-ce', 'docker.io'],
	fail2ban: ['fail2ban'],
	firewall: ['ufw'],
	git: ['git'],
	'build-essential': ['build-essential'],
	python3: ['python3'],
	'openssh-client': ['openssh-client'],
	curl: ['curl'],
	'ca-certificates': ['ca-certificates'],
	gnupg: ['gnupg'],
	gpgv: ['gpgv'],
	'apt-transport-https': ['apt-transport-https'],
	'debian-keyring': ['debian-keyring'],
	'debian-archive-keyring': ['debian-archive-keyring'],
	rsync: ['rsync'],
	'xz-utils': ['xz-utils'],
	unzip: ['unzip'],
	libatomic1: ['libatomic1'],
	'cifs-utils': ['cifs-utils'],
	'nfs-common': ['nfs-common'],
	fuse3: ['fuse3'],
	'wireguard-tools': ['wireguard-tools'],
	'dnsmasq-base': ['dnsmasq-base'],
	nftables: ['nftables'],
	quota: ['quota'],
	'python3-systemd': ['python3-systemd'],
	'git-lfs': ['git-lfs'],
	php: PHP_VERSION_IDS.map((v) => `php${v}-fpm`),
	nginx: ['nginx']
};

const KEYRING = '/etc/apt/keyrings/docker.asc';
/** The key Docker signs its packages with, the same for every distribution. */
const DOCKER_KEY = '9DC858229FC7DD38854AE2D88D81803C0EBFCD88';
/** The primary keys in the output of `gpg --show-keys --with-colons`; subkeys are not named. */
export function primaryKeys(text: string): string[] {
	const out: string[] = [];
	let primary = false;
	for (const line of text.split('\n')) {
		const field = line.split(':');
		if (field[0] === 'pub') primary = true;
		else if (field[0] === 'fpr' && primary) {
			out.push(field[9] ?? '');
			primary = false;
		}
	}
	return out;
}
/**
 * Fetches the signing key of a package repository and keeps it only when it is the known one: what
 * root installs from there is trusted for this key alone.
 */
export async function trustKey(
	url: string,
	file: string,
	fingerprint: string,
	whose: string,
	step: Step
): Promise<void> {
	await mkdir(dirname(file), { recursive: true, mode: 0o755 });
	const fresh = `${file}.new`;
	try {
		await step('curl', ['-fsSL', url, '-o', fresh], { timeoutMs: 120_000 });
		const keys = primaryKeys(
			(await exec('gpg', ['--batch', '--show-keys', '--with-colons', fresh])).stdout
		);
		if (keys.length !== 1 || keys[0] !== fingerprint)
			throw new AgentError(
				'exec_failed',
				`the signing key of ${whose} repository is not the known one (${keys.join(', ') || 'none'}); nothing was installed`
			);
		await chmod(fresh, 0o644);
		await rename(fresh, file);
	} finally {
		await rm(fresh, { force: true });
	}
}
/** The release name and processor apt knows this system by. */
export async function aptSystem(): Promise<{ codename: string; arch: string }> {
	const release = osRelease();
	const codename = release.UBUNTU_CODENAME || release.VERSION_CODENAME || '';
	const arch = (await exec('dpkg', ['--print-architecture'])).stdout.trim();
	if (!/^[a-z]+$/.test(codename) || !/^[a-z0-9]+$/.test(arch))
		throw new AgentError('exec_failed', `unsupported platform ${codename}/${arch}`);
	return { codename, arch };
}
const SOURCES = '/etc/apt/sources.list.d/docker.sources';
/** The deb822 apt source for Docker's official repository. */
export function dockerSources(distro: string, codename: string, arch: string): string {
	return [
		'Types: deb',
		`URIs: https://download.docker.com/linux/${distro}`,
		`Suites: ${codename}`,
		'Components: stable',
		`Architectures: ${arch}`,
		`Signed-By: ${KEYRING}`,
		''
	].join('\n');
}

/** `distro`: the name of the system in Docker's repository ("ubuntu", "debian"). */
export async function installDockerFromApt(
	distro: string,
	step: Step,
	log: (line: string) => void
): Promise<void> {
	const { codename, arch } = await aptSystem();
	// 1. the distribution's own packages conflict; apt refuses the whole command for one unknown name
	const old = await apt.installed([
		'docker.io',
		'docker-compose',
		'docker-compose-v2',
		'docker-doc',
		'podman-docker',
		'containerd',
		'runc'
	]);
	if (old.size > 0)
		await step('apt-get', ['remove', '-y', '-qq', ...WAIT_FOR_LOCK, ...old.keys()], { env });
	// 2. repository key and source
	await trustKey(
		`https://download.docker.com/linux/${distro}/gpg`,
		KEYRING,
		DOCKER_KEY,
		"Docker's",
		step
	);
	await writeFile(SOURCES, dockerSources(distro, codename, arch), { mode: 0o644 });
	log(`wrote ${SOURCES}`);
	// 3. the engine
	await apt.refresh(step);
	await apt.install(
		[
			'docker-ce',
			'docker-ce-cli',
			'containerd.io',
			'docker-buildx-plugin',
			'docker-compose-plugin'
		],
		step
	);
}
