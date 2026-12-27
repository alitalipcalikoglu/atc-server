// What kind of data an engine keeps: it decides the words and the filter of the data tab.
import type { Engine } from '#lib/databases.js';

export type Store = 'sql' | 'documents' | 'keys';
export const storeOf = (engine: Engine): Store =>
	engine === 'mongodb' ? 'documents' : engine === 'redis' || engine === 'valkey' ? 'keys' : 'sql';
