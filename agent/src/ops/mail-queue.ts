// What the mail server has not got rid of yet, and one mail sent to try the way out. Postfix runs in
// the container of the mail stack: its own commands are asked there, its log is read there.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { QUEUE_STUCK_HOURS } from '../../../src/lib/shared/agent/ops/mail.ts';
import { MAIL_STACK } from '../../../src/lib/shared/mail-stack.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { exec, execLines } from '../exec.ts';
import { DOCKER_BIN } from './docker-engine.ts';
import { defineOp } from './registry.ts';

const QUEUE_SHOWN = 100;
/** Room for a reply of several sentences; large receivers put their codes at its end. */
const REASON_MAX = 1000;
const LOG = '/var/log/mail/mail.log';
/** Lines of the log looked through for the test mail; a busy server writes this in minutes. */
const LOG_LINES = 5000;
export const testWait = { ms: 45_000, everyMs: 1500 };

/** Runs a command in the container; the answer is its output. */
export type InMail = (args: string[], input?: string) => Promise<string>;

async function mailContainer(): Promise<string> {
	const label = `label=com.docker.compose.project=${MAIL_STACK}`;
	const r = await exec(DOCKER_BIN, ['ps', '-q', '--no-trunc', '--filter', label], {
		timeoutMs: 15_000
	});
	const id = r.stdout.trim().split('\n')[0];
	if (r.code !== 0 || !id) throw new AgentError('not_found', 'the mail server is not running');
	return id;
}
/** The running mail server, asked once per call of an op. */
export async function inMail(): Promise<InMail> {
	const id = await mailContainer();
	return async (args, input) => {
		const flags = input === undefined ? [] : ['-i'];
		const r = await exec(DOCKER_BIN, ['exec', ...flags, id, ...args], {
			timeoutMs: 30_000,
			...(input === undefined ? {} : { input })
		});
		if (r.code !== 0)
			throw new AgentError(
				'exec_failed',
				r.stderr.trim().slice(-REASON_MAX) || `${args[0]}: ${r.code}`
			);
		return r.stdout;
	};
}

/** The sender a forwarded mail had before it got one of this server (`SRS0=hash=time=domain=name@…`). */
export const realSender = (sender: string): string => {
	const m = /^SRS0=[^=]+=[^=]+=([^=]+)=(.+)@[^@]+$/i.exec(sender);
	return m ? `${m[2]}@${m[1]}` : sender;
};

type Raw = {
	queue_id: string;
	arrival_time: number;
	message_size: number;
	sender: string;
	recipients?: { address: string; delay_reason?: string }[];
};
const queued = (line: string): Raw | null => {
	try {
		return JSON.parse(line) as Raw;
	} catch {
		return null; // cut: thousands of recipients, each with its reason
	}
};

/**
 * `postqueue -j`, one JSON object per line: every mail is counted and only the newest are kept.
 * Before: the whole answer was taken at once, and with some twenty thousand mails, when a stolen
 * password sends, it was too long to be read at all.
 */
export function queueReader(now = Date.now()) {
	let total = 0;
	let stuck = 0;
	let newest: Raw[] = [];
	const trim = () => {
		newest = newest.sort((a, b) => b.arrival_time - a.arrival_time).slice(0, QUEUE_SHOWN);
	};
	return {
		line: (text: string): void => {
			const arrived = Number(/"arrival_time": ?(\d+)/.exec(text.slice(0, 1000))?.[1]);
			// the rest of a line that came in pieces
			if (!text.startsWith('{') || !arrived) return;
			total++;
			if (arrived * 1000 < now - QUEUE_STUCK_HOURS * 3_600_000) stuck++;
			if (newest.length >= QUEUE_SHOWN * 2) trim();
			const mail = queued(text);
			if (mail) newest.push(mail);
		},
		end: (): OpResult<'mail.queue'> => {
			trim();
			return {
				total,
				stuck,
				messages: newest.map((r) => ({
					id: r.queue_id,
					arrivedAt: new Date(r.arrival_time * 1000).toISOString(),
					size: r.message_size,
					sender: realSender(r.sender),
					recipients: (r.recipients ?? []).slice(0, 20).map((x) => ({
						address: x.address,
						reason: x.delay_reason?.slice(0, REASON_MAX) ?? null
					}))
				}))
			};
		}
	};
}

type TestResult = OpResult<'mail.test'>;
/** What the log says of the mail with this Message-ID; null while it says nothing final. */
export function outcomeIn(log: string, messageId: string): TestResult | null {
	const lines = log.split('\n');
	const first = lines.find((l) => l.includes(`message-id=<${messageId}>`));
	const id = first && /: ([0-9A-Za-z]{5,24}): message-id=/.exec(first)?.[1];
	if (!id) return null;
	const said = lines.filter((l) => l.includes(`: ${id}: to=<`)).at(-1);
	const m = said && /, relay=(.*?), .*\bstatus=(sent|deferred|bounced) \((.*)\)\s*$/.exec(said);
	if (!m?.[1] || m[3] === undefined) return null;
	return {
		status: m[2] as TestResult['status'],
		relay: m[1] === 'none' ? null : m[1],
		reply: m[3].slice(0, REASON_MAX)
	};
}

const encoded = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
export function testMessage(p: OpParams<'mail.test'>, messageId: string): string {
	return [
		`From: <${p.from}>`,
		`To: <${p.to}>`,
		`Subject: =?utf-8?B?${encoded(p.subject)}?=`,
		`Message-ID: <${messageId}>`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'Content-Transfer-Encoding: base64',
		'Auto-Submitted: auto-generated',
		'',
		...(encoded(p.text).match(/.{1,76}/g) ?? []),
		''
	].join('\n');
}

export async function sendTest(p: OpParams<'mail.test'>, run: InMail): Promise<TestResult> {
	const messageId = `atc-${randomUUID()}@${p.from.slice(p.from.lastIndexOf('@') + 1)}`;
	await run(['sendmail', '-i', '-f', p.from, '--', p.to], testMessage(p, messageId));
	const until = Date.now() + testWait.ms;
	for (;;) {
		await sleep(testWait.everyMs);
		const said = outcomeIn(await run(['tail', '-n', String(LOG_LINES), LOG]), messageId);
		if (said) return said;
		if (Date.now() >= until) return { status: 'waiting', relay: null, reply: '' };
	}
}

export async function readQueue(
	id: string,
	signal: AbortSignal,
	run: typeof execLines = execLines
): Promise<OpResult<'mail.queue'>> {
	const queue = queueReader();
	let error = '';
	const code = await run(DOCKER_BIN, ['exec', id, 'postqueue', '-j'], {
		timeoutMs: 40_000,
		signal,
		onLine: queue.line,
		onError: (line) => (error = line)
	});
	if (code !== 0)
		throw new AgentError('exec_failed', error.slice(-REASON_MAX) || `postqueue: ${code}`);
	return queue.end();
}

defineOp('mail.queue', async (_p, ctx) => readQueue(await mailContainer(), ctx.signal));
defineOp('mail.queue.act', async ({ action, id }) => {
	const run = await inMail();
	await run(action === 'flush' ? ['postqueue', '-f'] : ['postsuper', '-d', id ?? 'ALL']);
	return { ok: true };
});
defineOp('mail.test', async (p) => sendTest(p, await inMail()));
