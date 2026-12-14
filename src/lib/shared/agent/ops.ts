// Every privileged operation the agent offers: name, params schema, result schema.
// The panel client and the agent server both import this file, so the two sides cannot drift.
import { z } from 'zod';

const nonNeg = z.number().int().nonnegative();

export const ops = {
	'agent.ping': {
		params: z.object({}).strict(),
		result: z.object({
			version: z.string(),
			protocol: z.number().int(),
			pid: nonNeg,
			uptimeSec: nonNeg
		})
	},
	'system.info': {
		params: z.object({}).strict(),
		result: z.object({
			hostname: z.string(),
			os: z.object({ id: z.string(), name: z.string(), version: z.string() }),
			kernel: z.string(),
			arch: z.string(),
			uptimeSec: nonNeg,
			bootTime: z.string(), // ISO
			loadavg: z.tuple([z.number(), z.number(), z.number()]),
			cpu: z.object({ model: z.string(), cores: nonNeg }),
			memory: z.object({
				totalBytes: nonNeg,
				availableBytes: nonNeg,
				swapTotalBytes: nonNeg,
				swapFreeBytes: nonNeg
			})
		})
	},
	'system.disks': {
		params: z.object({}).strict(),
		result: z.object({
			disks: z.array(
				z.object({
					mount: z.string(),
					device: z.string(),
					fstype: z.string(),
					totalBytes: nonNeg,
					usedBytes: nonNeg,
					availableBytes: nonNeg
				})
			)
		})
	}
} as const;

export type OpName = keyof typeof ops;
export type OpParams<N extends OpName> = z.infer<(typeof ops)[N]['params']>;
export type OpResult<N extends OpName> = z.infer<(typeof ops)[N]['result']>;

export function isOpName(name: string): name is OpName {
	return Object.prototype.hasOwnProperty.call(ops, name);
}
