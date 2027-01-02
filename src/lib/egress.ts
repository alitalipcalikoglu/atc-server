// Where an app may connect to, as the page shows it: one form for the apps on pm2 and the stacks.
import type { OpResult } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

type Status = OpResult<'walls.status'>;
export type EgressView = {
	/** The id of the app or the name of the stack, as the form sends it. */
	id: string;
	limited: boolean;
	/** The destinations, a line each. */
	allow: string;
	/** The rules are wanted and not in force, with the reason; null: nothing wrong. */
	failed: string | null;
	/** Written names without an address. */
	unknown: string[];
	/** Containers the rules cannot hold. */
	open: { container: string; reason: Status['problems'][number]['reason'] }[];
	/** What was refused in the last day, as it is written in the list. */
	refused: string[];
};

export const openReasons: Record<EgressView['open'][number]['reason'], () => string> = {
	host: m.egress_open_host,
	shared: m.egress_open_shared,
	driver: m.egress_open_driver
};
