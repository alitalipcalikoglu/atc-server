import { describe, expect, it } from 'vitest';
import { isRoutine, onlyReads, readSql, type SqlDialect } from './sql-text.js';

const count = (text: string, dialect: SqlDialect = 'postgres') =>
	readSql(text, dialect).statements.length;

describe('where a statement ends', () => {
	it.each<[string, SqlDialect, number]>([
		['select 1', 'postgres', 1],
		['select 1;', 'postgres', 1],
		['select 1; ; -- end', 'postgres', 1],
		['select 1; drop table a', 'postgres', 2],
		["select ';'", 'postgres', 1],
		["select 'it''s; fine'", 'postgres', 1],
		["select 'a\\'; drop table a; --'", 'postgres', 2],
		["select E'a\\'; b'", 'postgres', 1],
		["select 'a\\'; b'", 'mysql', 1],
		['select $$a; b$$', 'postgres', 1],
		['select $x$a; $$; b$x$', 'postgres', 1],
		['select a$1; select 2', 'postgres', 2],
		['select "a;b"', 'postgres', 1],
		['select `a;b`', 'mysql', 1],
		['select 1 /* a; /* b; */ c; */', 'postgres', 1],
		['select 1 # a; b', 'mysql', 1],
		['select 1 -- a; b\n; select 2', 'mysql', 2],
		// not a comment there: one minus one
		['select 1--1; select 2', 'mysql', 2],
		['  -- nothing\n', 'postgres', 0]
	])('%s (%s): %i', (text, dialect, n) => expect(count(text, dialect)).toBe(n));

	it('says when a quote or a comment has no end', () => {
		expect(readSql("select 'a", 'postgres').open).toBe(true);
		expect(readSql('select /* a', 'mysql').open).toBe(true);
		expect(readSql('select $$a', 'postgres').open).toBe(true);
	});
	it('finds a command of the client, not a backslash in a value', () => {
		expect(readSql('select 1 \\! id', 'postgres').clientCommand).toBe(true);
		expect(readSql("select '\\d'", 'postgres').clientCommand).toBe(false);
	});
});

it('tells what only reads', () => {
	const reads = (text: string, dialect: SqlDialect = 'postgres') =>
		onlyReads(readSql(text, dialect));
	expect(
		['select 1', '(select 1)', '/* x */ Show tables', 'explain select 1'].every((t) => reads(t))
	).toBe(true);
	expect(['delete from a', 'set x = 1', "copy a to program 'id'", ''].some((t) => reads(t))).toBe(
		false
	);
	// a comment the server runs
	expect(reads('select 1 /*!50000 into outfile "/x" */', 'mysql')).toBe(false);
});

it('knows a routine, whose body has statements of its own', () => {
	expect(
		isRoutine('create definer=`a`@`%` trigger t before insert on x for each row set @a=1')
	).toBe(true);
	expect(isRoutine('create or replace procedure p() begin end')).toBe(true);
	expect(isRoutine('create table procedure_log (a int)')).toBe(false);
});
