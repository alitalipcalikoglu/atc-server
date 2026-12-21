import * as m from '#lib/paraglide/messages.js';
import type { PauseKind } from '#lib/backups.js';

const labels: Record<PauseKind, () => string> = {
	app: m.backup_pause_app,
	stack: m.backup_pause_stack,
	container: m.backup_pause_container
};
/** The kind of what stops during a backup, in words. */
export const pauseKindLabel = (kind: PauseKind): string => labels[kind]();
