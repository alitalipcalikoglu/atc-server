// What a file operation of the system failed with, as an error of the agent's own.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

export const fsError = (e: unknown, path: string): AgentError => {
	const code = (e as NodeJS.ErrnoException).code;
	if (code === 'ENOENT') return new AgentError('not_found', `${path}: not found`);
	if (code === 'EEXIST') return new AgentError('conflict', `${path}: already exists`);
	if (code === 'ENOTEMPTY') return new AgentError('conflict', `${path}: directory not empty`);
	if (code === 'EACCES' || code === 'EPERM')
		return new AgentError('forbidden', `${path}: permission denied`);
	if (code === 'EISDIR') return new AgentError('bad_request', `${path}: is a directory`);
	if (code === 'ENOTDIR') return new AgentError('bad_request', `${path}: not a directory`);
	return new AgentError('exec_failed', `${path}: ${code ?? String(e)}`);
};
