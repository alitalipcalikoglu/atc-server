// Which data view a database has.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { DatabaseRow, Engine } from '#lib/server/databases/types.js';
import { keyValueData } from './key-value.js';
import { mongoData } from './mongodb.js';
import { myData } from './my-family.js';
import { postgresData } from './postgres.js';
import type { DataSource } from './types.js';

const SOURCES: Record<Engine, (row: DatabaseRow, a?: AgentLike) => DataSource> = {
	postgres: postgresData,
	mysql: myData,
	mariadb: myData,
	mongodb: mongoData,
	redis: keyValueData,
	valkey: keyValueData
};
export const dataOf = (row: DatabaseRow, a?: AgentLike): DataSource => SOURCES[row.engine](row, a);
