import { expect, it } from 'vitest';
import { connectedPeers, containerChange, pm2Change, unitOfJournalLine } from './events.ts';

it('takes the unit a manager journal line is about', () => {
	expect(
		unitOfJournalLine(
			JSON.stringify({
				UNIT: 'atc-vpn-dns.service',
				MESSAGE: 'Failed with result',
				MESSAGE_ID: 'd9b373ed55a64feb8242e02dbe79a49c'
			})
		)
	).toBe('atc-vpn-dns.service');
	expect(
		unitOfJournalLine(
			JSON.stringify({ UNIT: 'nginx.service', MESSAGE: 'Started nginx.', JOB_TYPE: 'start' })
		)
	).toBe('nginx.service');
	// regression (user report): reading a finished update's unit made the manager write this line,
	// which was read as a change and the unit read again, every second
	expect(
		unitOfJournalLine(
			JSON.stringify({
				UNIT: 'atc-update-mxwdufvw-9cbfka.service',
				MESSAGE:
					'atc-update-mxwdufvw-9cbfka.service: Failed to open /run/systemd/transient/atc-update-mxwdufvw-9cbfka.service: No such file or directory'
			})
		)
	).toBeNull();
	expect(unitOfJournalLine(JSON.stringify({ MESSAGE: 'Reloading.' }))).toBeNull();
	expect(unitOfJournalLine('not json')).toBeNull();
});

it('keeps the container actions that change its state, without exec noise', () => {
	const line = (Action: string) =>
		JSON.stringify({
			Type: 'container',
			Action,
			Actor: {
				ID: 'abc',
				Attributes: { name: 'shop-web-1', 'com.docker.compose.project': 'shop' }
			}
		});
	expect(containerChange(line('die'))).toEqual({
		id: 'abc',
		name: 'shop-web-1',
		action: 'die',
		project: 'shop'
	});
	expect(containerChange(line('health_status: healthy'))?.action).toBe('health_status: healthy');
	expect(containerChange(line('exec_start: sh -c true'))).toBeNull();
	expect(containerChange(JSON.stringify({ Type: 'network', Action: 'connect' }))).toBeNull();
});

it('reads the app of a pm2 log line', () => {
	expect(
		pm2Change('2026-12-19T17:00:00: PM2 log: App [shop:0] exited with code [1] via signal [SIGINT]')
	).toEqual({
		app: 'shop',
		event: 'exited'
	});
	expect(pm2Change('PM2 log: App [shop:0] starting in -fork mode-')?.event).toBe('starting');
	expect(pm2Change('PM2 log: Stopping app:shop id:0')).toEqual({ app: 'shop', event: 'stopping' });
	expect(pm2Change('PM2 log: Concurrent actions limited to 2')).toBeNull();
});

it('counts a device connected while its handshake is recent', () => {
	const text = 'AAA=\t1000\nBBB=\t0\nCCC=\t700\n';
	expect(connectedPeers(text, 1100)).toEqual(['AAA=']);
	expect(connectedPeers(text, 870)).toEqual(['AAA=', 'CCC=']);
	expect(connectedPeers('', 1000)).toEqual([]);
});

// audit 2026-12-23: every unit that changed was read with a program of its own, the mounts, scopes
// and one-command units that change all the time included; the pages show services
it('tells the changes of services, not of what systemd makes for a moment', async () => {
	const { isShownUnit } = await import('./events.ts');
	for (const name of [
		'nginx.service',
		'atc-panel.service',
		'pm2-root.service',
		'getty@tty1.service'
	])
		expect(isShownUnit(name)).toBe(true);
	for (const name of [
		'run-r0a1b2c3d4e5f.service',
		'run-u412.service',
		'session-12.scope',
		'mnt-disk.mount',
		'apt-daily.timer',
		'user.slice'
	])
		expect(isShownUnit(name)).toBe(false);
});
