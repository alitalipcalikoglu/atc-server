import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { encryptSecret } from '#lib/server/crypto.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { endPause, myData } from './my-family.js';
import { postgresData } from './postgres.js';

endPause.ms = 0;
const row = {
	id: 'shop',
	name: 'shop',
	engine: 'mysql',
	containerName: 'atc-db-shop',
	passwordEnc: encryptSecret('x')
} as unknown as DatabaseRow;

/**
 * A server on which a statement ends only when its session is killed, or with its client when the
 * time of that is over; `holds`: what each question for the session finds.
 */
function server(holds: string[]) {
	const asked: string[] = [];
	let end: (() => void) | null = null;
	const a: AgentLike = {
		call: ((
			_op: string,
			p: { stdin: string; timeoutMs: number },
			o: { onEvent: (e: string, d: unknown) => void }
		) => {
			asked.push(p.stdin);
			if (p.stdin.includes('delimiter'))
				return new Promise((done, fail) => {
					end = () => done({ exitCode: 1 });
					setTimeout(() => fail(new AgentError('timeout', 'did not end')), p.timeoutMs);
				});
			if (p.stdin.startsWith('kill')) end?.();
			if (p.stdin.startsWith('select is_used_lock'))
				o.onEvent('log', { chunk: Buffer.from(`${holds.shift()}\n`).toString('base64') });
			return Promise.resolve({ exitCode: 0 });
		}) as never
	};
	return { a, asked };
}

// regression: MySQL's time limit is for `select` alone: the panel said "stopped" while the change
// went on, and who sent it again had it twice
describe('a change that takes too long', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());
	const outcome = async (a: AgentLike, write = true): Promise<string> => {
		const said = myData(row, a)
			.query(null, write ? 'update t set a = 1' : 'select 1', write)
			.then(
				() => 'done',
				(e: Error) => e.message
			);
		await vi.advanceTimersByTimeAsync(200_000);
		return said;
	};

	it('is ended in the server before its client goes, and only then called stopped', async () => {
		const { a, asked } = server(['42', '42', 'NULL']);
		expect(await outcome(a)).toMatch(/durduruldu\./);
		const mark = /get_lock\('(atc-[0-9a-f]{12})', 0\)/.exec(asked[0])?.[1];
		expect(mark).toBeTruthy();
		expect(asked[1]).toBe(`select is_used_lock('${mark}');\n`);
		expect(asked[2]).toBe('kill 42;\n');
		// nothing is kept before the statement is over
		expect(asked[0]).toMatch(
			/set autocommit = 0;[^]*update t set a = 1[^]*row_count\(\)[^]*commit/
		);
	});

	it('is not called stopped when nobody can say what became of it', async () => {
		const { a, asked } = server(['NULL']);
		expect(await outcome(a)).toMatch(/doğrulanamadı/);
		expect(asked.join('')).not.toContain('kill');
	});

	it('takes no lock for a statement that only reads', async () => {
		const { a, asked } = server([]);
		expect(await outcome(a, false)).toMatch(/durduruldu\./);
		expect(asked).toHaveLength(1);
		expect(asked[0]).not.toContain('get_lock');
	});
});

describe('the statements of the data view', () => {
	/** Answers the columns of a table, and keeps the rest. */
	const table = (engine: 'mysql' | 'postgres', columns: string) => {
		const asked: string[] = [];
		const a: AgentLike = {
			call: ((
				_op: string,
				p: { stdin: string },
				o: { onEvent: (e: string, d: unknown) => void }
			) => {
				asked.push(p.stdin);
				const chunk = Buffer.from(/column_type|format_type/.test(p.stdin) ? columns : '');
				o.onEvent('log', { chunk: chunk.toString('base64') });
				return Promise.resolve({ exitCode: 0 });
			}) as never
		};
		const at = { ...row, engine, dbName: 'shop', dbUser: 'shop' } as unknown as DatabaseRow;
		return { asked, data: engine === 'mysql' ? myData(at, a) : postgresData(at, a) };
	};
	const xml = (name: string, type: string) =>
		`<row><field name="c0">${name}</field><field name="c1">${type}</field><field name="c2">0</field><field name="c3" xsi:nil="true" /><field name="c4">1</field><field name="c5">0</field></row>`;
	const MY = `<?xml version="1.0"?>\n<resultset>${xml('c0', 'int')}${xml('flags', 'bit(8)')}</resultset>`;
	const PG = 'a,b,c,d,e,f\nc0,integer,f,,t,f\nnote,json,t,,f,f\n';
	const page = { page: 1, sort: { column: 'c0', order: 'desc' as const } };

	// regression: `c0` was the name the answer gives its first column, and the list was sorted by it
	it('sorts by the column of the table, whatever the answer calls its own', async () => {
		for (const [engine, columns] of [
			['mysql', MY],
			['postgres', PG]
		] as const) {
			const { asked, data } = table(engine, columns);
			await data.rows(engine === 'mysql' ? 't' : 'public.t', page);
			expect(asked.join('')).toMatch(/order by atc_row\.[`"]c0[`"] desc/);
		}
	});

	// regression: the export has four minutes, and the server ended it after thirty seconds
	it('gives an export the time an export has, and writes one record in one line', async () => {
		const my = await table('mysql', MY).data.exportJob('t', page, 'json');
		expect(my?.stdin).toContain('max_execution_time = 240000');
		expect(my?.stdin).toContain('replace(replace(json_object(');
		const pg = await table('postgres', PG).data.exportJob('public.t', page, 'json');
		expect(pg?.env?.join(' ')).toContain('statement_timeout=240000');
		expect(pg?.stdin).toContain('chr(10) || chr(13)');
	});

	it('takes a bit column as the number its bits make', async () => {
		const { asked, data } = table('mysql', MY);
		await data.insert('t', { flags: '5' }).catch(() => undefined);
		expect(asked.join('')).toContain('(`flags`) values (5)');
		await expect(data.insert('t', { flags: '0x05' })).rejects.toThrow(/bit/);
	});

	// regression: the row of a table that inherits has the same key, and was changed as well
	it('names the table a PostgreSQL row lies in', async () => {
		const { asked, data } = table('postgres', PG);
		await data.remove('public.t', '["1","16400"]').catch(() => undefined);
		expect(asked.at(-1)).toContain(`where "c0" = '1' and tableoid = '16400'`);
	});
});
