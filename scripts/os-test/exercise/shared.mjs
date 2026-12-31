// The agent as the cases ask it.
import { existsSync } from 'node:fs';
import { call as ask } from '../agent.mjs';
import { sh } from '../kit.mjs';

if (!existsSync('/.dockerenv'))
	throw new Error('only for the containers of scripts/os-test/run.sh');
/** What the agent said in the case that runs. */
export const logs = [];
export const call = (op, params = {}) => ask(op, params, (line) => logs.push(line));
/** What answers on a port of this system: `SSH-` from sshd, `refused` from nothing. */
export const answers = (port) =>
	sh(`bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port} && head -c 4 <&3' 2>/dev/null || echo refused`);
