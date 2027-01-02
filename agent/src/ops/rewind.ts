// Where a replay of MySQL's log of changes ends. Its image brings no program that reads binary logs
// (mysqlbinlog), so the heads of the events are read here: each says when it was written and how
// long it is.
import { constants } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { WAL_HISTORY, WAL_LIST_MAX, WAL_PIECE } from '../../../src/lib/shared/agent/ops/rewind.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { openFile } from '../open-file.ts';
import { isActive } from '../os/units.ts';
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

type Piece = { name: string; size: number };
/** Regular files only: the folder is the container's own, and a link there leads anywhere. */
async function plainFile(folder: string, name: string): Promise<(Piece & { at: number }) | null> {
	const st = await lstat(join(folder, name)).catch(() => null);
	return st?.isFile() ? { name, size: st.size, at: st.mtimeMs / 1000 } : null;
}
const sized = ({ name, size }: Piece): Piece => ({ name, size });

defineOp('rewind.pieces', async ({ folder, after, since }) => {
	const names = (await readdir(folder)).sort();
	const all = names.filter((n) => WAL_PIECE.test(n));
	const pieces: Piece[] = [];
	let more = false;
	for (const name of after === null ? all : all.filter((n) => n > after)) {
		const piece = await plainFile(folder, name);
		if (!piece || (after === null && pieces.length === 0 && piece.at < since)) continue;
		if (pieces.length === WAL_LIST_MAX) {
			more = true;
			break;
		}
		pieces.push(sized(piece));
	}
	const histories: Piece[] = [];
	for (const name of names.filter((n) => WAL_HISTORY.test(n))) {
		const piece = await plainFile(folder, name);
		if (piece) histories.push(sized(piece));
	}
	return { pieces, histories, more, gap: after !== null && !all.includes(after) };
});

/** What systemd runs for a fence, and the timers it may be under: one guards while the other is set. */
const fenceUnits = (name: string): [string, string] => [
	`atc-fence-${name}-a`,
	`atc-fence-${name}-b`
];
const timerOn = (unit: string): Promise<boolean> => isActive(`${unit}.timer`);
const timerOff = async (unit: string): Promise<void> => {
	await exec('systemctl', ['stop', `${unit}.timer`], { timeoutMs: 30_000, okCodes: [0, 5] });
	await exec('systemctl', ['reset-failed', `${unit}.timer`, `${unit}.service`], {
		timeoutMs: 30_000,
		okCodes: [0, 1, 5]
	});
};

async function setFence(name: string, seconds: number | null): Promise<void> {
	const [a, b] = fenceUnits(name);
	if (seconds === null) {
		await timerOff(a);
		await timerOff(b);
		return;
	}
	const next = (await timerOn(a)) ? b : a;
	// the other one goes on guarding until this one is set
	await timerOff(next);
	await exec(
		'systemd-run',
		[
			`--unit=${next}`,
			`--on-active=${Math.max(1, Math.floor(seconds))}`,
			'--timer-property=AccuracySec=1s',
			'--collect',
			'--quiet',
			`--description=ATC Server: stops ${name}, whose lease has ended`,
			...['--', 'docker', 'stop', '-t', '15', name]
		],
		{ timeoutMs: 30_000 }
	);
	await timerOff(next === a ? b : a);
}

/** Two servers may say at the same moment that it goes on: one timer is set after the other. */
const turns = new Map<string, Promise<void>>();
defineOp('docker.fence', async ({ name, seconds }) => {
	const before = turns.get(name) ?? Promise.resolve();
	const mine = before.catch(() => undefined).then(() => setFence(name, seconds));
	turns.set(name, mine);
	try {
		await mine;
	} finally {
		if (turns.get(name) === mine) turns.delete(name);
	}
	return { ok: true as const };
});
