// Run as root before every start of the panel (ExecStartPre of atc-panel.service): a change of
// APP_KEY that was cut between the database and the configuration is ended first, so the panel never
// starts with a key its database was not written with. Nothing waits: nothing is opened.
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import { finishKeyChange, keyChangePending } from './lib/rekey-core.mjs';
import { makeRoomToOpen } from '../src/lib/shared/node/db-room.ts';

const envFile = `${CONF_DIR}/panel.env`;
if (keyChangePending(envFile)) {
	const file = readEnv('panel').DATABASE_URL ?? '/var/lib/atc-server/panel.db';
	makeRoomToOpen(file);
	const db = new (createRequire(import.meta.url)('better-sqlite3'))(file, { fileMustExist: true });
	try {
		db.pragma('busy_timeout = 10000');
		const r = finishKeyChange(db, envFile);
		console.log(
			r.finished
				? `the key change that was cut is finished: ${r.byNext} secrets are read with the new key`
				: 'the key change that was cut had not reached the database: the key in use stays'
		);
	} finally {
		db.close();
	}
}
