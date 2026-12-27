// One command of a database client inside the container of the database: its text goes in through
// standard input (an argument stands in the list of processes for every account of the server) and
// its answer comes back whole, up to a bound.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { pageReadSignal } from '#lib/server/platform/page-read.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { EXEC_STDIN_MAX } from '#lib/shared/agent/ops/docker.js';
import * as m from '#lib/paraglide/messages.js';
import { DataError, type Job } from './types.js';

/** What the answer to one page or one query may weigh here. */
export const ANSWER_BYTES = 8 * 1024 * 1024;
/** How long a statement that reads may take, in the server and here. */
export const READ_MS = 30_000;
export const WRITE_MS = 60_000;
/** How long a table may take to be written to a file: the browser waits for the first byte. */
export const EXPORT_MS = 4 * 60_000;

export type Answer = {
	out: string;
	/** There was more than `ANSWER_BYTES`: the end of `out` is missing. */
	cut: boolean;
};

/** The client's last words, without the notices before them. */
export const lastWords = (err: string): string => {
	const lines = err.split('\n').filter((l) => l.trim() && !/^-{5,}$/.test(l));
	const from = lines.findIndex((l) => /^(ERROR|FATAL|Mongo\w*Error|\w*Error)\b/.test(l));
	return lines
		.slice(from < 0 ? -3 : from)
		.join('\n')
		.slice(0, 1000);
};

/**
 * Runs it and answers with what it wrote. `whole`: a change is never stopped for the size of its
 * answer (ending the client would take the change back); the rest of the answer is left out.
 */
export async function runClient(
	container: string,
	job: Job,
	{
		write = false,
		a = agent,
		stop
	}: {
		write?: boolean;
		a?: AgentLike;
		/** Ends a change that took too long in the server itself; true when it is known to be undone. */
		stop?: () => Promise<boolean>;
	} = {}
): Promise<Answer> {
	if (job.stdin.length > EXEC_STDIN_MAX) throw new DataError(m.db_data_too_large());
	const pieces: Buffer[] = [];
	let bytes = 0;
	let err = '';
	const full = new AbortController();
	const left = pageReadSignal();
	const signal = left ? AbortSignal.any([full.signal, left]) : full.signal;
	const timeoutMs = write ? WRITE_MS : READ_MS;
	const onEvent = (event: string, data: unknown): void => {
		if (event !== 'log') return;
		const said = data as { chunk?: string; line?: string };
		if (said.chunk === undefined) {
			if (err.length < 16_000) err += `${said.line ?? ''}\n`;
			return;
		}
		if (bytes >= ANSWER_BYTES) return;
		const chunk = Buffer.from(said.chunk, 'base64');
		pieces.push(chunk);
		bytes += chunk.length;
		if (bytes >= ANSWER_BYTES && !write) full.abort();
	};
	// asked while the client is still there: with it goes the session, and nobody could say then
	// whether the change had ended or was taken back
	const stopping: { over?: Promise<boolean> } = {};
	const timer =
		write && stop
			? setTimeout(() => {
					stopping.over = stop().catch(() => false);
				}, timeoutMs)
			: undefined;
	const tooLong = async (): Promise<DataError> => {
		const seconds = String(timeoutMs / 1000);
		const over = !write || (await stopping.over);
		return new DataError(
			over ? m.db_data_timeout({ seconds }) : m.db_data_timeout_unknown({ seconds })
		);
	};
	const answer = (): Answer => ({
		out: Buffer.concat(pieces).toString('utf8'),
		cut: bytes >= ANSWER_BYTES
	});
	try {
		const r = await a.call(
			'docker.exec',
			{
				id: container,
				cmd: job.cmd,
				env: job.env,
				stdin: job.stdin,
				raw: true,
				// the server's own limit comes first and says why
				timeoutMs: timeoutMs + (timer ? 30_000 : 5000)
			},
			{ timeoutMs: timeoutMs + 45_000, signal, onEvent }
		);
		if (r.exitCode !== 0 && (await stopping.over)) throw await tooLong();
		if (r.exitCode !== 0) throw new DataError(lastWords(err) || m.db_data_failed());
		return answer();
	} catch (e) {
		if (full.signal.aborted) return answer();
		if (e instanceof AgentError && e.code === 'timeout') throw await tooLong();
		throw e;
	} finally {
		clearTimeout(timer);
	}
}
