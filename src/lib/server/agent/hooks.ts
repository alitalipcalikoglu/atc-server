// Called by the agent client after every op that succeeded: caches of what an op changes drop
// their reading. Its own module, so tests that replace the client keep it.
import type { OpName } from '#lib/shared/agent/ops.js';

export const agentHooks: { done: ((op: OpName) => void)[] } = { done: [] };
