import { describe, expect, it } from 'vitest';
import { parseAptList, parseDpkgQuery } from './apt.ts';
import { parseSupportDates } from './distro-info.ts';
import { withLocale } from './locale-gen.ts';

describe('Debian', () => {
	it('switches a locale on in /etc/locale.gen once', () => {
		const list = '# comment\n# tr_TR.UTF-8 UTF-8\n# tr_TR ISO-8859-9\nen_US.UTF-8 UTF-8\n';
		const on = withLocale(list, 'tr_TR.UTF-8');
		expect(on).toBe('# comment\ntr_TR.UTF-8 UTF-8\n# tr_TR ISO-8859-9\nen_US.UTF-8 UTF-8\n');
		expect(withLocale(on, 'tr_TR.UTF-8')).toBe(on);
		expect(withLocale('', 'tr_TR.UTF-8')).toBe('tr_TR.UTF-8 UTF-8\n');
	});
	it('counts the LTS years as support', () => {
		const csv =
			'version,codename,series,created,release,eol,eol-lts,eol-elts\n12,Bookworm,bookworm,2021-08-14,2023-06-10,2026-06-10,2028-06-30,2033-06-30\n';
		expect(parseSupportDates(csv, 'bookworm').supportEnd).toBe('2028-06-30');
	});
	it('knows the security updates by their suite', () => {
		const text =
			'libc6/stable-security 2.41-12+deb13u1 arm64 [upgradable from: 2.41-12]\ncurl/stable 8.14.1-2 arm64 [upgradable from: 8.14.1-1]\n';
		expect(parseAptList(text).map((p) => p.security)).toEqual([true, false]);
		expect(parseDpkgQuery('ufw\tinstalled\t0.36.2-9\n').get('ufw')).toBe('0.36.2-9');
	});
});
