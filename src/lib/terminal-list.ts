import type { TerminalSession } from '#lib/server/host/terminal.js';

/** The open shells, newest first, and the accounts a new one can run as. */
export type TerminalList = { sessions: TerminalSession[]; users: string[] };
