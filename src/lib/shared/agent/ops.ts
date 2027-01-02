// Every privileged operation the agent offers: name, params schema, result schema.
// The panel client and the agent server both import this file, so the two sides cannot drift.
// The operations are in ops/, one file per area; the shapes they share in ops/schemas.ts.
import type { z } from 'zod';
import { systemOps } from './ops/system.ts';
import { terminalOps } from './ops/terminal.ts';
import { filesOps } from './ops/files.ts';
import { dockerOps } from './ops/docker.ts';
import { dockerImageOps } from './ops/docker-images.ts';
import { panelOps } from './ops/panel.ts';
import { caddyOps } from './ops/caddy.ts';
import { appsOps } from './ops/apps.ts';
import { securityOps } from './ops/security.ts';
import { networkOps } from './ops/network.ts';
import { backupOps } from './ops/backup.ts';
import { runtimeOps } from './ops/runtime.ts';
import { mailOps } from './ops/mail.ts';
import { remoteOps } from './ops/remote.ts';
import { rewindOps } from './ops/rewind.ts';

export * from './ops/schemas.ts';

export const ops = {
	...systemOps,
	...terminalOps,
	...filesOps,
	...dockerOps,
	...dockerImageOps,
	...panelOps,
	...caddyOps,
	...appsOps,
	...securityOps,
	...networkOps,
	...backupOps,
	...runtimeOps,
	...mailOps,
	...remoteOps,
	...rewindOps
} as const;

export type OpName = keyof typeof ops;
export type OpParams<N extends OpName> = z.infer<(typeof ops)[N]['params']>;
export type OpResult<N extends OpName> = z.infer<(typeof ops)[N]['result']>;

export function isOpName(name: string): name is OpName {
	return Object.prototype.hasOwnProperty.call(ops, name);
}
