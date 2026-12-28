import { expect, it } from 'vitest';
import { PHP_VERSION_IDS } from '../../../src/lib/shared/php.ts';
import { uncoveredOrigins } from './unattended-upgrades.ts';
import { DEBIAN_PACKAGE_NAMES } from './apt.ts';
import { phpPackages, presentIn, SURY_PATCHES, SURY_PINS, surySources } from './sury.ts';

it('asks for the packages of this system and trusts one key for them', () => {
	const text = surySources('noble', 'arm64');
	expect(text).toContain('Suites: noble');
	expect(text).toContain('Signed-By: /etc/apt/keyrings/atc-php.gpg');
});

it('lets the repository replace nothing but PHP and what PHP needs', () => {
	const [rest, own] = SURY_PINS.split('\n\n');
	expect(rest).toMatch(/^Package: \*\n.*sury.*\nPin-Priority: 100$/);
	expect(own).toMatch(/^Package: php\* libpcre2-\* libgd3\n/);
	// ahead of the distribution's own (500) would replace them all
	expect(own).toContain('Pin-Priority: 500');
});

it('keeps the versions apart, and the dependency list knows each', () => {
	expect(phpPackages('8.4')).toContain('php8.4-fpm');
	expect(phpPackages('8.4').every((n) => n.startsWith('php8.4-'))).toBe(true);
	expect(DEBIAN_PACKAGE_NAMES.php).toEqual(PHP_VERSION_IDS.map((v) => `php${v}-fpm`));
});

// regression: the packages others only suggest are in the same listing, so php-common, with its
// timer, stayed behind after the last version
it('takes a package dpkg has only heard of for absent', () => {
	expect(presentIn('un  php-apcu\nii  php-common\nrc  php8.4-fpm\n')).toEqual([
		'php-common',
		'php8.4-fpm'
	]);
});

// regression: the daily patches took nothing but the distribution's own packages, so a security fix
// of PHP waited until somebody pressed the button
it('has the daily patches take PHP, and names the publishers they leave out', () => {
	const policy = [
		' 500 https://packages.sury.org/php noble/main arm64 Packages',
		'     release o=deb.sury.org,a=noble,n=noble,c=main,b=arm64',
		'     release v=24.04,o=Ubuntu,a=noble-security,n=noble,l=Ubuntu,c=main,b=arm64',
		'     release o=Docker,a=noble,l=Docker CE,c=stable,b=arm64',
		'     release a=now'
	].join('\n');
	const own = 'Unattended-Upgrade::Allowed-Origins:: "${distro_id}:${distro_codename}-security";\n';
	expect(uncoveredOrigins(policy, own)).toEqual(['Docker', 'deb.sury.org']);
	expect(uncoveredOrigins(policy, own + SURY_PATCHES)).toEqual(['Docker']);
	expect(uncoveredOrigins(policy, 'Unattended-Upgrade::Origins-Pattern:: "origin=*";\n')).toEqual(
		[]
	);
});
