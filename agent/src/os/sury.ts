// PHP for the Debian family: every version side by side from packages.sury.org, whose maintainer packages
// PHP for Debian itself. The distribution brings one version; the web server for the files of an app
// is the distribution's own nginx. Nothing here runs as a service: an app starts both itself
// (install/php-server.sh).
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { exec } from '../exec.ts';
import type { PhpVersion } from '../../../src/lib/shared/php.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { apt, aptSystem, trustKey } from './apt.ts';
import { read } from './files.ts';
import type { PhpPackages, Step } from './types.ts';

const HOST = 'packages.sury.org';
const KEYRING = '/etc/apt/keyrings/atc-php.gpg';
/** Primary key of the repository (DEB.SURY.ORG Automatic Signing Key). */
const KEY = '15058500A0235D97F5D10063B188E2B695BD4743';
const SOURCES = '/etc/apt/sources.list.d/atc-php.sources';
const PINS = '/etc/apt/preferences.d/atc-php';

export const surySources = (codename: string, arch: string): string =>
	[
		'Types: deb',
		`URIs: https://${HOST}/php/`,
		`Suites: ${codename}`,
		'Components: main',
		`Architectures: ${arch}`,
		`Signed-By: ${KEYRING}`,
		''
	].join('\n');

/**
 * The repository also carries newer builds of libraries the whole system uses. Only PHP and what its
 * packages cannot do without come from there; for the rest the distribution's own stay ahead.
 */
export const SURY_PINS = [
	'Package: *',
	`Pin: origin ${HOST}`,
	'Pin-Priority: 100',
	'',
	'Package: php* libpcre2-* libgd3',
	`Pin: origin ${HOST}`,
	'Pin-Priority: 500',
	''
].join('\n');

/**
 * The daily patches of the system take only what the distribution itself publishes. What the panel
 * brings from elsewhere has to be named, or a security fix of PHP waits until somebody looks.
 */
const PATCHES = '/etc/apt/apt.conf.d/52atc-php';
export const SURY_PATCHES = `// Written by ATC Server: security fixes of PHP come with the daily patches
Unattended-Upgrade::Origins-Pattern:: "origin=deb.sury.org";
`;
const patch = async (on: boolean): Promise<void> => {
	if (!on) return rm(PATCHES, { force: true });
	if ((await read(PATCHES)) !== SURY_PATCHES)
		await writeFile(PATCHES, SURY_PATCHES, { mode: 0o644 });
};

/** What common projects ask for (WordPress, Laravel, Symfony, Drupal); some are inside PHP by now. */
const EXTENSIONS = [
	'bcmath',
	'curl',
	'gd',
	'gmp',
	'intl',
	'json',
	'mbstring',
	'mysql',
	'opcache',
	'pgsql',
	'redis',
	'soap',
	'sqlite3',
	'xml',
	'zip'
];
export const phpPackages = (version: string): string[] =>
	['fpm', 'cli', ...EXTENSIONS].map((name) => `php${version}-${name}`);

const there = (path: string): Promise<boolean> =>
	stat(path).then(
		() => true,
		() => false
	);

async function addRepository(step: Step, log: (line: string) => void): Promise<void> {
	const { codename, arch } = await aptSystem();
	await trustKey(`https://${HOST}/php/apt.gpg`, KEYRING, KEY, 'the PHP', step);
	await mkdir('/etc/apt/preferences.d', { recursive: true, mode: 0o755 });
	await writeFile(PINS, SURY_PINS, { mode: 0o644 });
	await writeFile(SOURCES, surySources(codename, arch), { mode: 0o644 });
	log(`wrote ${SOURCES}`);
	await apt.refresh(step);
}

/** Whether it is masked; no answer is an error, not a no. */
const isDown = async (unit: string): Promise<boolean> =>
	(await exec('systemctl', ['is-enabled', unit], { okCodes: [0, 1, 4] })).stdout.trim() ===
	'masked';
/** Masked before its package comes: the package would start it, on ports that are Caddy's. */
const keepDown = (unit: string, step: Step): Promise<void> => step('systemctl', ['mask', unit]);

/** What a listing of dpkg has on the system; a package it merely heard of is `un`. */
export const presentIn = (listing: string): string[] =>
	listing.split('\n').flatMap((line) => {
		const [status, name] = line.trim().split(/\s+/);
		return name && status !== 'un' ? [name] : [];
	});
/** The packages by the start of their name, the ones removed but for their settings too. */
const present = async (pattern: string): Promise<string[]> =>
	presentIn(
		(
			await exec('dpkg-query', ['-W', '-f', '${db:Status-Abbrev} ${Package}\\n', pattern], {
				okCodes: [0, 1]
			})
		).stdout
	);

export const suryPhp: PhpPackages = {
	releases: async (versions) => {
		const found = await apt.installed(versions.map((v) => `php${v}-fpm`));
		const out = new Map<PhpVersion, string>();
		for (const v of versions) {
			const release = found.get(`php${v}-fpm`);
			if (release) out.set(v, /\d+\.\d+\.\d+/.exec(release)?.[0] ?? release);
		}
		return out;
	},
	install: async (version, step, log) => {
		const fpm = `php${version}-fpm`;
		const had = await apt.installed(['nginx', fpm]);
		await addRepository(step, log);
		const known = await apt.candidates(phpPackages(version));
		const names = phpPackages(version).filter((n) => known.get(n));
		if (!names.includes(fpm) || !names.includes(`php${version}-cli`))
			throw new AgentError('not_found', `the repository has no PHP ${version} for this system`);
		if (!had.has(fpm)) await keepDown(`${fpm}.service`, step);
		if (!had.has('nginx')) await keepDown('nginx.service', step);
		await apt.install([...names, 'nginx'], step, { recommended: false });
		await patch(true);
	},
	before: async (version) => {
		const fpm = `php${version}-fpm`;
		const masked = await isDown(`${fpm}.service`);
		return {
			// one the administrator installed runs on as it did
			foreign: (await apt.installed([fpm])).has(fpm) && !masked,
			packages: await present(`php${version}*`),
			masked
		};
	},
	nginxBefore: async () => ({
		installed: (await apt.installed(['nginx'])).has('nginx'),
		masked: await isDown('nginx.service')
	}),
	remove: async (version, step, { packages, masked }) => {
		const names = (await present(`php${version}-*`)).filter((n) => !packages.includes(n));
		if (names.length) await apt.remove(names, step);
		if (!masked && (await isDown(`php${version}-fpm.service`)))
			await step('systemctl', ['unmask', `php${version}-fpm.service`]);
	},
	patch,
	forget: async (step, before) => {
		// that it is masked does not make it the panel's: an administrator may have done that
		if (before && !before.installed && (await isDown('nginx.service'))) {
			const nginx = await apt.installed(['nginx', 'nginx-common']);
			if (nginx.size) await apt.remove([...nginx.keys()], step);
			if (!before.masked) await step('systemctl', ['unmask', 'nginx.service']);
		}
		// it starts a clean-up of session files twice an hour; anything else of PHP still needs it
		const left = await present('php*');
		if (left.join() === 'php-common') await apt.remove(left, step);
		for (const file of [SOURCES, PINS, KEYRING, PATCHES]) if (await there(file)) await rm(file);
	}
};
