// What WireGuard forgets: it keeps a device's last handshake and traffic only as long as the
// interface lives, so after a reboot every device looked as if it had never connected. Every look
// at the interface adds what its counters grew by to the totals kept with the device.
import { eq } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { vpnDevice } from '#lib/server/db/schema.js';
import { vpnAgent } from './apply.js';
import { getVpn, listDevices } from './store.js';

export type Peer = { publicKey: string; latestHandshake: number; rx: number; tx: number };

/** A counter smaller than at the last look started again from zero: all of it is new. */
const grown = (now: number, seen: number): number => (now >= seen ? now - seen : now);

/** Stores what the interface says now; devices with nothing new are not written. */
export function recordPeers(peers: readonly Peer[], db: Db = getDb()): void {
	const byKey = new Map(peers.map((p) => [p.publicKey, p]));
	db.transaction((tx) => {
		for (const d of listDevices(tx as unknown as Db)) {
			const p = byKey.get(d.publicKey);
			// not on the interface (turned off): its counters start from zero when it comes back
			const rx = p?.rx ?? 0;
			const sent = p?.tx ?? 0;
			const at = p?.latestHandshake ? new Date(p.latestHandshake * 1000).toISOString() : null;
			const lastHandshakeAt =
				at && (!d.lastHandshakeAt || at > d.lastHandshakeAt) ? at : d.lastHandshakeAt;
			if (rx === d.rxSeen && sent === d.txSeen && lastHandshakeAt === d.lastHandshakeAt) continue;
			tx.update(vpnDevice)
				.set({
					lastHandshakeAt,
					rxTotal: d.rxTotal + grown(rx, d.rxSeen),
					txTotal: d.txTotal + grown(sent, d.txSeen),
					rxSeen: rx,
					txSeen: sent
				})
				.where(eq(vpnDevice.id, d.id))
				.run();
		}
	});
}

/** The five-minute look; asks the agent nothing while the VPN is off or has no device. */
export async function sampleVpn(db: Db = getDb()): Promise<void> {
	if (!getVpn(db)?.enabled || listDevices(db).length === 0) return;
	// the devices alone: the whole status starts five programs for what the page shows
	const status = await vpnAgent().call('vpn.peers', {}, { timeoutMs: 20_000 });
	if (status.active) recordPeers(status.peers, db);
}
