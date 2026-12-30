// Whose backups are in a repository two servers of one name write to.
import { beforeEach, describe, expect, it } from 'vitest';
import { hostname } from 'node:os';
import { ownIdentity } from '#lib/server/platform/own-identity.js';
import { adoptServer, otherServers, ownedBy, ownerTag } from './backup-owner.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

const OTHER = 'server:00112233aabbccdd';
const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
const snap = (n: number, ...tags: string[]) => ({
	hostname: hostname(),
	time: day(n),
	tags: ['files', ...tags]
});

describe('whose a snapshot is', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		ownIdentity(db, new Date(day(10)));
	});

	// regression: one without an identity counted as this server's by its name and its age, and
	// retention let go of the backups of a second server of that name
	it("goes by the identity; one without is nobody's until the administrator says so", () => {
		const list = [snap(1), snap(12, ownerTag(db))];
		expect(list.map(ownedBy(db))).toEqual([false, true]);
		expect(otherServers(list, db)).toEqual([{ host: hostname(), server: null, count: 1 }]);
		adoptServer(hostname(), null, db);
		expect(list.map(ownedBy(db))).toEqual([true, true]);
		expect(otherServers(list, db)).toEqual([]);
	});

	// regression: two servers of one name thinned each other's backups in a shared repository
	it('takes nothing of another server of the same name for its own', () => {
		const list = [snap(1), snap(12, ownerTag(db)), snap(13, OTHER)];
		// the one without an identity can be either's: neither lets go of it
		expect(list.map(ownedBy(db))).toEqual([false, true, false]);
	});

	it('takes over what the administrator says is its own', () => {
		const list = [snap(1), snap(12, ownerTag(db)), snap(13, OTHER)];
		adoptServer(hostname(), null, db);
		expect(list.map(ownedBy(db))).toEqual([true, true, false]);
		adoptServer(hostname(), OTHER.slice(7), db);
		expect(list.map(ownedBy(db))).toEqual([true, true, true]);
	});

	it('is another one on another machine', () => {
		const first = ownIdentity(db, new Date(), 'machine-a');
		expect(ownIdentity(db, new Date(), 'machine-a').id).toBe(first.id);
		expect(ownIdentity(db, new Date(), 'machine-b').id).not.toBe(first.id);
	});
});
