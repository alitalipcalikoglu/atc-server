// What an app may reach, as the page shows it: one form for the apps on pm2 and the stacks. Outside
// this server (`EgressView`) and among its other services (`ReachView`).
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
	error: string | null;
	/** Written names without an address. */
	unknown: string[];
	/** Containers the rules cannot hold. */
	open: { container: string; reason: Status['problems'][number]['reason'] }[];
	/** What was refused in the last day, as it is written in the list. */
	refused: string[];
};

/**
 * A service of this server: `db:<id>`, `app:<id>`, `stack:<name>`, `port:<number>`, or a container
 * that is none of these: `container:<name>`.
 */
export type ReachItem = `${'db' | 'app' | 'stack' | 'port' | 'container'}:${string}`;
export type ReachView = Pick<EgressView, 'id' | 'limited' | 'error' | 'open'> & {
	kind: 'app' | 'stack';
	options: { value: ReachItem; label: string }[];
	given: ReachItem[];
	/** Ports of other programs, as they are written. */
	ports: string;
	/** What its variables name (databases, apps, ports): open without being picked. */
	named: string[];
	refused: { value: ReachItem; label: string }[];
};
export type WallsView = { egress: EgressView; reach: ReachView };

export const openReasons: Record<EgressView['open'][number]['reason'], () => string> = {
	host: m.egress_open_host,
	shared: m.egress_open_shared,
	driver: m.egress_open_driver
};
