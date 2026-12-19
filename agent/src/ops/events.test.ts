import { expect, it } from 'vitest';
import { connectedPeers, containerChange, pm2Change, unitOfJournalLine } from './events.ts';

it('takes the unit a manager journal line is about', () => {
	expect(
		unitOfJournalLine(
			JSON.stringify({ UNIT: 'atc-vpn-dns.service', MESSAGE: 'Failed with result' })
		)
	).toBe('atc-vpn-dns.service');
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
