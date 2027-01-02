// The looks of every minute at the copies, the guards and the databases watched for others.
import { schedule } from '#lib/server/platform/scheduler.js';
import { tendGuards } from './guard.js';
import { tendStandbys } from './standby.js';
import { tellTaken, tendLeases } from './takeover.js';
import { tendWitnesses } from './witness.js';

export function registerStandbys(): void {
	// each by itself: fetching a long log must not keep the word from going out
	schedule('databases.standby', '* * * * *', () => tendStandbys(), { light: true });
	schedule('databases.lease', '* * * * *', () => tendLeases(), { light: true });
	schedule('databases.witness', '* * * * *', () => tendWitnesses(), { light: true });
	schedule('databases.guard', '* * * * *', () => tendGuards(), { light: true });
	schedule('databases.taken', '* * * * *', () => tellTaken(), { light: true });
}
