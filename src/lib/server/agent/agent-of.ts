// Kept apart from the client: a test that puts another agent in the client's place is given that one
// here too. While both were in one file, such a test asked the real agent of the machine.
import { agent, type AgentLike } from './client.js';

/** The agent of a call that a test may give its own. */
export const agentOf = (deps: { agent?: AgentLike }): AgentLike => deps.agent ?? agent;
