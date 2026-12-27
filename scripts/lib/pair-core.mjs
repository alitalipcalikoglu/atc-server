// The key `atc pair` makes: another panel reads the figures and the open alerts of this server with
// it. The form is the one of src/lib/server/api/keys.ts; a test signs in with a key made here.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { note } from './recover-core.mjs';

/** @param {import('better-sqlite3').Database} db @param {string} name */
const drop = (db, name) =>
	db.prepare('delete from api_key where name = ? and created_by is null').run(name).changes;

/**
 * Takes the key of a pairing back; a key made in the panel stays.
 * @param {import('better-sqlite3').Database} db
 * @param {string} name
 * @returns {boolean} whether there was one
 */
export function removePairKey(db, name) {
	return db.transaction(() => {
		const gone = drop(db, name) > 0;
		if (gone) note(db, 'api.unpair', name);
		return gone;
	})();
}

/**
 * A key of the same name that was made here before is replaced: a pairing that is done again leaves
 * none behind. A key made in the panel belongs to an account and stays.
 * @param {import('better-sqlite3').Database} db
 * @param {string} name
 * @returns {string} the token, which is kept nowhere
 */
export function addPairKey(db, name) {
	const token = `atc_${randomBytes(32).toString('base64url')}`;
	db.transaction(() => {
		drop(db, name);
		db.prepare(
			`insert into api_key (id, name, prefix, token_hash, scopes, created_by, created_at)
			 values (?, ?, ?, ?, ?, null, ?)`
		).run(
			randomUUID(),
			name,
			token.slice(0, 10),
			createHash('sha256').update(token).digest('hex'),
			JSON.stringify(['server:read', 'alerts:read']),
			new Date().toISOString()
		);
		note(db, 'api.pair', name);
	})();
	return token;
}
