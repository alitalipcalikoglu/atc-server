// TEST ONLY: the operations of the stand-in for the agent that need no connection: what the tests of
// the browser get over the socket (fake-agent.ts), a unit test asks for here
// (src/lib/server/agent/stand-ins-testing.ts).
import { handleApps } from './fake-apps.ts';
import { handleFs } from './fake-fs.ts';
import { handleHost } from './fake-host.ts';
import { runSteps } from './fake-jobs.ts';
import { handleMail } from './fake-mail.ts';
import { handleRemote } from './fake-remote.ts';

type Say = (event: string, data: unknown) => void;

/** The answer; null for an operation that is not here. Throws `FsFail` for a refusal. */
export function answerOp(op: string, p: Record<string, unknown>, say: Say): unknown {
	if (op === 'job.runSteps') return runSteps(p, say);
	if (op.startsWith('fs.') && op !== 'fs.strayLinks') return handleFs(op, p, say);
	if (op === 'disk.parts') return handleFs(op, p, say);
	if (op.startsWith('remote.')) return handleRemote(op, p, say);
	return handleHost(op, p, say) ?? handleApps(op, p, say) ?? handleMail(op, p);
}
