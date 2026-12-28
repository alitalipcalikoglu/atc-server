// Daily security patches of the Debian family: unattended-upgrades, started by apt's systemd timer.
// Each setting is a file of its own beside the distribution's; removing it restores the default.
import { cleanup } from '../cancel.ts';
import { stat, utimes } from 'node:fs/promises';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exists, read, write } from './files.ts';
import { readPatchRuns } from './patch-log.ts';
import { forgetStarts } from './units.ts';
import type { AutoUpdates } from './types.ts';

const PROGRAM = '/usr/bin/unattended-upgrade';
const AUTO_UPGRADES = '/etc/apt/apt.conf.d/20auto-upgrades';
/**
 * The package lists are read every day whether or not patches install on their own: without it the
 * panel counted updates on an old list and said there were none.
 */
export const periodicConf = (enabled: boolean): string =>
	`// Written by ATC Server (Server > Settings)\nAPT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "${enabled ? '1' : '0'}";\n`;
/** Patches were switched off by an earlier version, which switched the lists off with them. */
export const listsOff = (text: string): boolean =>
	/Update-Package-Lists\s+"0"/.test(text) && /Unattended-Upgrade\s+"0"/.test(text);

export function parseAutoUpgrades(text: string): boolean {
	return /APT::Periodic::Unattended-Upgrade\s+"1"/.test(text);
}

/** `Unattended-Upgrade::Automatic-Reboot` in `apt-config dump`; absent means off. */
export function parseAutoReboot(text: string): boolean {
	return /^Unattended-Upgrade::Automatic-Reboot\s+"(true|1|yes)";/im.test(text);
}
/** `busctl -j` prints `{"type":"t","data":<microseconds>}`; a stopped timer answers 0. */
export function parseTimerNext(text: string): string | null {
	const us = Number(/"data"\s*:\s*(\d+)/.exec(text)?.[1] ?? 0);
	// "never" is the largest 64-bit value, far outside what a date can hold
	return us > 0 && us < 8.64e18 ? new Date(us / 1000).toISOString() : null;
}
const DAILY_TIMER = '/org/freedesktop/systemd1/unit/apt_2ddaily_2dupgrade_2etimer';
const TIMER = 'apt-daily-upgrade.timer';
const TIMER_CONF = `/etc/systemd/system/${TIMER}.d/atc-server.conf`;
const TIMER_STAMP = `/var/lib/systemd/timers/stamp-${TIMER}`;
// apt reads its directory in name order: after the distribution's 50unattended-upgrades
const REBOOT_CONF = '/etc/apt/apt.conf.d/99zz-atc-server';

/** `OnCalendar=*-*-* 06:00:00` of `systemctl show`; any other schedule is not a daily time. */
export const parseDailyTime = (text: string): string | null =>
	/OnCalendar=\*-\*-\* (\d\d:\d\d):00 /.exec(text)?.[1] ?? null;
/** `Automatic-Reboot-Time "04:00"` of `apt-config dump`; "now" (the default) is no time. */
export const parseRebootTime = (text: string): string | null =>
	/^Unattended-Upgrade::Automatic-Reboot-Time\s+"(\d\d:\d\d)";/im.exec(text)?.[1] ?? null;
export const timerConf = (time: string): string =>
	`# Written by ATC Server (Server > Settings)\n[Timer]\nOnCalendar=\nOnCalendar=*-*-* ${time}:00\nRandomizedDelaySec=10m\n`;
export const rebootConf = (reboot: boolean, time: string): string =>
	`// Written by ATC Server (Server > Settings)\nUnattended-Upgrade::Automatic-Reboot "${String(reboot)}";\nUnattended-Upgrade::Automatic-Reboot-Time "${time}";\n`;

/**
 * The publishers of installed repositories the daily patches leave out: `apt-cache policy` names
 * every repository, `apt-config dump` what the patches take. The distribution's own are never named
 * (which of them count is its choice).
 */
export function uncoveredOrigins(policy: string, dump: string): string[] {
	const patterns = [
		...dump.matchAll(/^Unattended-Upgrade::(?:Origins-Pattern|Allowed-Origins)::\s+"(.*)";/gim)
	];
	const covered = patterns.map(([, text = '']) =>
		(/(?:^|,)\s*(?:origin|o)=([^,]+)/.exec(text)?.[1] ?? text.split(':')[0] ?? '').trim()
	);
	const names = [...policy.matchAll(/^\s*release\s.*?\bo=([^,\n]+)/gm)].map(([, name = '']) =>
		name.trim()
	);
	return [...new Set(names)]
		.filter((n) => !/^(Ubuntu|Debian|Debian Backports|UbuntuESM(Apps)?)$/.test(n))
		.filter((n) => !covered.some((c) => c === '*' || c === n))
		.sort();
}

const patchTime = (): Promise<string | null> =>
	exec('systemctl', ['show', TIMER, '-p', 'TimersCalendar'], { timeoutMs: 10_000 }).then(
		(r) => parseDailyTime(r.stdout),
		() => null
	);

/**
 * The panel's two periodic values, in a file of its own that apt reads last. They were written
 * over the distribution's `20auto-upgrades`, and what an administrator had put there (how often
 * packages are downloaded or cleaned) was gone at the first click.
 */
export const PERIODIC_CONF = '/etc/apt/apt.conf.d/99zz-atc-server-periodic';

async function keepLists(): Promise<void> {
	if (listsOff(await read(AUTO_UPGRADES)) && !(await exists(PERIODIC_CONF)))
		await write(PERIODIC_CONF, periodicConf(false));
}

/** Whether patches install on their own: what apt itself reads, from all its files together. */
export function patchesOn(dump: string, own: string, distribution: string): boolean {
	if (dump.trim() !== '') return parseAutoUpgrades(dump);
	// apt-config did not answer: the last file that says it counts
	return parseAutoUpgrades(/Unattended-Upgrade\s+"/.test(own) ? own : distribution);
}

export const unattendedUpgrades: AutoUpdates = {
	state: async () => {
		await keepLists();
		const [auto, own, installed, conf, policy, next, last, time] = await Promise.all([
			read(AUTO_UPGRADES),
			read(PERIODIC_CONF),
			exists(PROGRAM),
			exec('apt-config', ['dump'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' })),
			exec('apt-cache', ['policy'], { timeoutMs: 20_000 }).catch(() => ({ stdout: '' })),
			exec(
				'busctl',
				[
					'-j',
					'get-property',
					'org.freedesktop.systemd1',
					DAILY_TIMER,
					'org.freedesktop.systemd1.Timer',
					'NextElapseUSecRealtime'
				],
				{ timeoutMs: 10_000 }
			).catch(() => ({ stdout: '' })),
			stat('/var/lib/apt/periodic/unattended-upgrades-stamp').catch(() => null),
			patchTime()
		]);
		const enabled = patchesOn(conf.stdout, own, auto);
		return {
			installed,
			enabled,
			lastRunAt: last?.mtime.toISOString() ?? null,
			nextRunAt: installed && enabled ? parseTimerNext(next.stdout) : null,
			time,
			autoReboot: parseAutoReboot(conf.stdout),
			rebootTime: parseRebootTime(conf.stdout),
			uncovered: uncoveredOrigins(policy.stdout, conf.stdout)
		};
	},
	setEnabled: async (enabled) => {
		if (!(await exists(PROGRAM)))
			throw new AgentError('not_found', 'unattended-upgrades is not installed');
		await write(PERIODIC_CONF, periodicConf(enabled));
	},
	setSchedule: async ({ time, reboot, rebootTime }) => {
		await write(TIMER_CONF, timerConf(time));
		await write(REBOOT_CONF, rebootConf(reboot, rebootTime));
		const state = await exec('systemctl', ['is-active', TIMER], {
			timeoutMs: 10_000,
			okCodes: [0, 3, 4]
		});
		await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
		if (state.stdout.trim() === 'active') {
			// The timer is persistent: a time earlier today would count as missed and run at once.
			// Its stamp says "ran just now", so the next run is the next chosen time.
			await exec('systemctl', ['stop', TIMER], { timeoutMs: 30_000 });
			try {
				const now = new Date();
				await utimes(TIMER_STAMP, now, now).catch(() => write(TIMER_STAMP, ''));
			} finally {
				// saved a few times in a row, the timer would be refused and patches would stop coming
				await cleanup(async () => {
					await forgetStarts(TIMER);
					await exec('systemctl', ['start', TIMER], { timeoutMs: 30_000 });
				});
			}
		}
	},
	runs: readPatchRuns
};
