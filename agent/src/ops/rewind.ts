// Where a replay of MySQL's log of changes ends. Its image brings no program that reads binary logs
// (mysqlbinlog), so the heads of the events are read here: each says when it was written and how
// long it is.
import { constants } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { openFile } from '../open-file.ts';
import { defineOp } from './registry.ts';

const MAGIC = Buffer.from([0xfe, 0x62, 0x69, 0x6e]);
/** Time, kind, server, length, next position and flags, as every event begins. */
const HEAD = 19;
/** A transaction begins with one of these: with a GTID, without, or with one that has a tag. */
const BEGINS = new Set([33, 34, 42]);
/** The end of a file and its head are no change: a replay that is to stop behind them stops before. */
const IDLE = new Set([3, 4, 15, 27, 35]);
const PIECE = 1024 * 1024;

/**
 * Where the changes written until `until` (seconds) end; null when the file has none of them.
 * `over`: what comes after them is later, and so are the files behind this one.
 */
export async function scanBinlog(
	path: string,
	until: number
): Promise<{ end: number | null; over: boolean }> {
	// the folder is the container's own: a link there would have root read whatever it points to
	const file = await openFile(path, constants.O_NOFOLLOW);
	try {
		const buffer = Buffer.alloc(PIECE);
		let from = 0;
		let have = 0;
		const headAt = async (at: number): Promise<Buffer | null> => {
			if (at < from || at + HEAD > from + have) {
				from = at;
				have = (await file.read(buffer, 0, PIECE, at)).bytesRead;
			}
			return at + HEAD <= from + have ? buffer.subarray(at - from, at - from + HEAD) : null;
		};
		const magic = Buffer.alloc(MAGIC.length);
		await file.read(magic, 0, magic.length, 0);
		if (!magic.equals(MAGIC)) throw new AgentError('bad_request', `${path} is no binary log`);
		const { size } = await file.stat();
		let at = MAGIC.length;
		let end: number | null = null;
		for (;;) {
			const head = await headAt(at);
			if (!head) return { end, over: false };
			if (BEGINS.has(head.readUInt8(4)) && head.readUInt32LE(0) > until) return { end, over: true };
			const length = head.readUInt32LE(9);
			// what the server is writing at this moment is not whole yet
			if (length < HEAD || at + length > size) return { end, over: false };
			at += length;
			if (!IDLE.has(head.readUInt8(4))) end = at;
		}
	} finally {
		await file.close();
	}
}

const numberOf = (name: string): number => Number(name.slice(name.lastIndexOf('.') + 1));

defineOp('rewind.binlogEnd', async ({ folder, from, until }) => {
	const first = numberOf(from);
	const files = (await readdir(folder))
		.filter((f) => /^binlog\.\d+$/.test(f) && numberOf(f) >= first)
		.sort((a, b) => numberOf(a) - numberOf(b));
	if (files[0] !== from) throw new AgentError('not_found', `${from} is not among the logs`);
	let last = { file: from, position: MAGIC.length };
	for (const [i, file] of files.entries()) {
		if (numberOf(file) !== first + i)
			throw new AgentError('not_found', `a log before ${file} is missing`);
		const { end, over } = await scanBinlog(join(folder, file), until);
		if (end !== null) last = { file, position: end };
		if (over) break;
	}
	return last;
});
