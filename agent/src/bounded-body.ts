// The body of an answer from somewhere else, read whole into memory, but never more than a bound:
// what answers decides how much it sends, and this process runs as root with little room. `text()`
// and `json()` take all of it first, so a look at the length afterwards comes too late
// (audit 2026-12-23).
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

/** The whole body, at most `max` bytes; `what` names the answer in the error. */
export async function readBounded(res: Response, max: number, what: string): Promise<Buffer> {
	const tooLarge = () => new AgentError('exec_failed', `${what}: larger than ${max} bytes`);
	const cancel = () => res.body?.cancel().catch(() => undefined);
	// said up front: not a byte of it is read
	if (Number(res.headers.get('content-length') ?? 0) > max) {
		await cancel();
		throw tooLarge();
	}
	if (!res.body) return Buffer.alloc(0);
	const reader = res.body.getReader();
	const parts: Uint8Array[] = [];
	let got = 0;
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		got += value.length;
		if (got > max) {
			// the rest is not waited for
			await reader.cancel().catch(() => undefined);
			throw tooLarge();
		}
		parts.push(value);
	}
	return Buffer.concat(parts);
}

export async function textBounded(res: Response, max: number, what: string): Promise<string> {
	return (await readBounded(res, max, what)).toString('utf8');
}

export async function jsonBounded<T>(res: Response, max: number, what: string): Promise<T> {
	const text = await textBounded(res, max, what);
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new AgentError('exec_failed', `${what}: not valid JSON`);
	}
}
