import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { vpnDevice } from '#lib/server/db/schema.js';
import { recordPeers } from './traffic.js';

const setup = () => {
	const db = createDb(':memory:');
	runMigrations(db);
	db.insert(vpnDevice)
		.values({
			id: 'phone',
			name: 'Phone',
			publicKey: 'PK',
			pskEnc: 'x',
			address: '10.8.0.2',
			createdAt: '2026-12-01T00:00:00.000Z'
		})
		.run();
	return { db, row: () => db.select().from(vpnDevice).get()! };
};
const T = 1_797_700_000;

// regression (user report): after a server restart every VPN device looked as if it had never
// connected and its traffic was back to zero
describe('VPN device history', () => {
	it('adds up the traffic across interface restarts and keeps the last handshake', () => {
		const { db, row } = setup();
		recordPeers([{ publicKey: 'PK', latestHandshake: T, rx: 1000, tx: 400 }], db);
		recordPeers([{ publicKey: 'PK', latestHandshake: T + 60, rx: 1500, tx: 400 }], db);
		expect(row()).toMatchObject({ rxTotal: 1500, txTotal: 400 });
		// the server restarted: WireGuard starts from nothing
		recordPeers([{ publicKey: 'PK', latestHandshake: 0, rx: 0, tx: 0 }], db);
		expect(row()).toMatchObject({
			rxTotal: 1500,
			txTotal: 400,
			lastHandshakeAt: new Date((T + 60) * 1000).toISOString()
		});
		recordPeers([{ publicKey: 'PK', latestHandshake: T + 900, rx: 200, tx: 50 }], db);
		expect(row()).toMatchObject({
			rxTotal: 1700,
			txTotal: 450,
			lastHandshakeAt: new Date((T + 900) * 1000).toISOString()
		});
	});

	it('counts again from zero for a device that was off the interface, and looks twice for free', () => {
		const { db, row } = setup();
		recordPeers([{ publicKey: 'PK', latestHandshake: T, rx: 100, tx: 10 }], db);
		recordPeers([], db);
		recordPeers([{ publicKey: 'PK', latestHandshake: T, rx: 300, tx: 30 }], db);
		recordPeers([{ publicKey: 'PK', latestHandshake: T, rx: 300, tx: 30 }], db);
		expect(row()).toMatchObject({ rxTotal: 400, txTotal: 40 });
	});
});
