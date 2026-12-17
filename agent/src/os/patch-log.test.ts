import { describe, expect, it } from 'vitest';
import { joinPatchRuns, parsePatchHistory } from './patch-log.ts';

const iso = (local: string) => new Date(local).toISOString();
const START = 'INFO Starting unattended upgrades script';

const HISTORY = `
Start-Date: 2026-12-15  06:08:28
Commandline: /usr/bin/unattended-upgrade
Upgrade: sudo:arm64 (1.9.9-1ubuntu2.7, 1.9.9-1ubuntu2.8), libc6:arm64 (2.35-1, 2.35-2, automatic)
End-Date: 2026-12-15  06:08:29

Start-Date: 2026-12-15  21:03:02
Commandline: apt-get install -y ffmpeg
Install: ffmpeg:arm64 (4.4)
End-Date: 2026-12-15  21:03:09
`;

describe('joinPatchRuns', () => {
	it('lists each run with the versions it installed, newest first', () => {
		const log = [
			`2026-12-15 06:08:28,900 ${START}`,
			'2026-12-15 06:08:28,950 INFO Packages that will be upgraded: libc6 sudo',
			'2026-12-15 06:08:31,279 INFO All upgrades installed',
			`2026-12-15 09:44:26,982 ${START}`,
			`2026-12-16 06:35:01,931 ${START}`,
			'2026-12-16 06:35:02,516 INFO No packages found that can be upgraded unattended and no pending auto-removals'
		].join('\n');
		expect(joinPatchRuns(log, HISTORY)).toEqual([
			{
				startedAt: iso('2026-12-16T06:35:01.931'),
				result: 'nothing',
				packages: [],
				kept: [],
				error: null
			},
			{
				startedAt: iso('2026-12-15T09:44:26.982'),
				result: 'download',
				packages: [],
				kept: [],
				error: null
			},
			{
				startedAt: iso('2026-12-15T06:08:28.900'),
				result: 'installed',
				packages: [
					{ name: 'sudo', from: '1.9.9-1ubuntu2.7', to: '1.9.9-1ubuntu2.8' },
					{ name: 'libc6', from: '2.35-1', to: '2.35-2' }
				],
				kept: [],
				error: null
			}
		]);
	});

	it('says why a package was not installed', () => {
		const log = [
			`2026-12-15 06:08:26,405 ${START}`,
			'2026-12-15 06:08:27,000 WARNING Package grub-common has conffile prompt and needs to be upgraded manually',
			'2026-12-15 06:08:27,100 INFO Package docker-ce is marked to be held back.',
			'2026-12-15 06:08:27,200 INFO Package nginx is blacklisted.',
			'2026-12-15 06:08:28,687 INFO Packages that will be upgraded: openssl sudo',
			'2026-12-15 06:08:31,279 ERROR Installing the upgrades failed!',
			'2026-12-15 06:08:31,280 ERROR error message: installArchives() failed',
			'2026-12-15 06:08:31,281 ERROR dpkg returned a error! See /var/log/x for details'
		].join('\n');
		const [run] = joinPatchRuns(log, HISTORY);
		expect(run?.result).toBe('failed');
		expect(run?.error).toBe('installArchives() failed');
		expect(run?.packages.map((p) => p.name)).toEqual(['sudo', 'libc6']);
		expect(run?.kept).toEqual([
			{ name: 'grub-common', reason: 'config' },
			{ name: 'docker-ce', reason: 'hold' },
			{ name: 'nginx', reason: 'excluded' },
			{ name: 'openssl', reason: 'failed' }
		]);
	});

	it('still names the packages when the history is rotated away, and the other way round', () => {
		const log = [
			`2026-12-15 06:08:26,405 ${START}`,
			'2026-12-15 06:08:28,687 INFO Packages that will be upgraded: sudo',
			'2026-12-15 06:08:31,279 INFO All upgrades installed'
		].join('\n');
		expect(joinPatchRuns(log, '')[0]).toMatchObject({
			result: 'installed',
			packages: [{ name: 'sudo', from: null, to: null }],
			kept: []
		});
		expect(joinPatchRuns('', HISTORY)).toHaveLength(1);
		expect(joinPatchRuns('', '')).toEqual([]);
	});

	it('tells a run that was cut short from the daily download step', () => {
		const cut = [
			`2026-12-16 06:08:26,405 ${START}`,
			'2026-12-16 06:08:28,687 INFO Packages that will be upgraded: curl'
		].join('\n');
		expect(joinPatchRuns(cut, '')[0]).toMatchObject({
			result: 'unknown',
			kept: [{ name: 'curl', reason: 'failed' }]
		});
		expect(joinPatchRuns(`2026-12-16 14:38:41,700 ${START}`, '')[0]?.result).toBe('download');
	});

	it('ignores what the user installed by hand', () => {
		expect(parsePatchHistory(HISTORY)).toHaveLength(1);
	});
});
