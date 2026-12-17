import { describe, expect, it } from 'vitest';
import {
	dnsConf,
	localeKey,
	ownDns,
	parseDns,
	parseResolvConf,
	parseLang
} from './host-settings.ts';
import {
	parseDailyTime,
	parseRebootTime,
	rebootConf,
	timerConf
} from '../os/unattended-upgrades.ts';
import { parseSupportedLocales } from '../os/locale-gen.ts';

describe('host settings', () => {
	it('reads the DNS servers of the host and of its links', () => {
		const text =
			'Global: 1.1.1.1 8.8.8.8\nLink 2 (enp0s5): 10.0.0.1 fe80::1%2\nLink 3 (docker0):\nLink 4 (wg0): 10.0.0.1\n';
		expect(parseDns(text)).toEqual({
			global: ['1.1.1.1', '8.8.8.8'],
			links: ['10.0.0.1', 'fe80::1%2']
		});
		expect(parseDns('')).toEqual({ global: [], links: [] });
	});
	it('reads the servers of a host without systemd-resolved', () => {
		expect(
			parseResolvConf('# x\nsearch lan\nnameserver 10.0.0.1\nnameserver 10.0.0.1\nnameserver ::1\n')
		).toEqual(['10.0.0.1', '::1']);
	});
	it('reads back the servers it wrote, and replaces those set elsewhere', () => {
		const conf = dnsConf(['1.1.1.1', '2606:4700::1111']);
		expect(ownDns(conf)).toEqual(['1.1.1.1', '2606:4700::1111']);
		expect(conf).toContain('DNS=\nDNS=1.1.1.1');
		expect(ownDns('')).toEqual([]);
	});
	it('knows a daily time from any other schedule', () => {
		const show = (c: string) => `TimersCalendar={ OnCalendar=${c} ; next_elapse=Fri 2026-12-18 }`;
		expect(parseDailyTime(show('*-*-* 06:00:00'))).toBe('06:00');
		expect(parseDailyTime(show('Mon *-*-* 06:00:00'))).toBeNull();
		expect(parseDailyTime(show('*-*-* 06,18:00:00'))).toBeNull();
		expect(timerConf('03:30')).toContain('OnCalendar=\nOnCalendar=*-*-* 03:30:00\n');
	});
	it('reads the reboot time it wrote; "now" is no time', () => {
		expect(parseRebootTime(rebootConf(true, '04:30'))).toBe('04:30');
		expect(parseRebootTime('Unattended-Upgrade::Automatic-Reboot-Time "now";')).toBeNull();
	});
	it('offers only UTF-8 locales and finds installed ones under their other spelling', () => {
		expect(
			parseSupportedLocales('tr_TR.UTF-8 UTF-8\ntr_TR ISO-8859-9\nen_IN UTF-8\n# x\n')
		).toEqual(['tr_TR.UTF-8', 'en_IN']);
		expect(localeKey('tr_TR.UTF-8')).toBe(localeKey('tr_TR.utf8'));
		expect(parseLang('   System Locale: LANG=tr_TR.UTF-8\n                  LC_TIME=x\n')).toBe(
			'tr_TR.UTF-8'
		);
		expect(parseLang('')).toBe('C.UTF-8');
	});
});
