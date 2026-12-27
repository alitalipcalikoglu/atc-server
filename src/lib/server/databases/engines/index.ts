// The engines a managed database can run on, each with everything the panel has to know about it.
import type { Engine } from '#lib/server/databases/types.js';
import { keyValue } from './key-value.js';
import { mariadb } from './mariadb.js';
import { mongodb } from './mongodb.js';
import { mysql } from './mysql.js';
import { postgres } from './postgres.js';
import type { DatabaseEngine } from './types.js';

const DRIVERS: Record<Engine, DatabaseEngine> = {
	postgres,
	mysql,
	mariadb,
	mongodb,
	redis: keyValue('redis'),
	valkey: keyValue('valkey')
};

export const engineOf = (row: { engine: Engine }): DatabaseEngine => DRIVERS[row.engine];
