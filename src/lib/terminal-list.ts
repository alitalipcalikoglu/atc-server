import type { TerminalSession } from '#lib/server/host/terminal.js';

/** The open shells, newest first, the accounts a new one can run as, and who asks. */
export type TerminalList = { sessions: TerminalSession[]; users: string[]; me: string };
