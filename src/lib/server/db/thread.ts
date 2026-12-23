// Work on the panel's SQLite file beside the panel: a thread of its own with a connection of its own.
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';

/**
 * Runs `body` with a connection of its own to the file, on a thread of its own: the panel goes on.
 * `body` is the text of a function body with `db` and `input` in scope; what it returns is the answer.
 * The connection is closed whatever happens in it, and before the answer is given.
 */
export function onOwnThread<T>(
	file: string,
	body: string,
	readonly: boolean,
	input: Readonly<Record<string, string | number | boolean>> = {}
): Promise<T> {
	const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
	const code = `
		const { parentPort, workerData } = require('node:worker_threads');
		const Database = require(workerData.sqlite);
		const { input } = workerData;
		const db = new Database(workerData.file, { readonly: ${readonly}, fileMustExist: true });
		try {
			parentPort.postMessage((() => { ${body} })());
		} finally {
			db.close();
		}`;
	return new Promise((done, fail) => {
		const w = new Worker(code, { eval: true, workerData: { sqlite, file, input } });
		let answer: { value: T } | null = null;
		w.once('message', (value: T) => (answer = { value }));
		w.once('error', fail);
		w.once('exit', (c) => {
			if (answer && c === 0) done(answer.value);
			else fail(new Error(`database thread ended with ${c}`));
		});
	});
}
