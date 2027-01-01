// What this server says of itself: to its own list of servers and, over the REST API, to another
// panel that watches it. The schemas are the contract between the two: the one that asks reads the
// answer with the schema the other one documents.
import { and, desc, eq, ne } from 'drizzle-orm';
import os from 'node:os';
import { z } from 'zod';
import pkg from '../../../../package.json' with { type: 'json' };
import { isSetupDone } from '#lib/server/auth/users.js';
import { ownIdentity } from '#lib/server/platform/own-identity.js';
import { getDb } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { latestStats, rootDisk } from '#lib/server/host/monitor.js';
import { eventText } from '#lib/server/notify/text.js';
import { openAlertCount } from '#lib/server/notify/notification-view.js';
import { updateAttention } from '#lib/server/panel/update-view.js';
import type { ServerAlert, ServerFigures } from '#lib/servers.js';
import { SEVERITIES } from '#lib/shared/notify.js';

const amount = z.number().min(0);
const size = z.object({ totalBytes: amount, usedBytes: amount });
export const figuresOut = z.object({
	id: z.string().max(64),
	version: z.string().max(40),
	hostname: z.string().max(255),
	at: z.string().max(40).nullable(),
	uptimeSec: amount,
	cores: amount,
	cpuPct: amount.nullable(),
	memory: size.nullable(),
	disk: size,
	load: z.tuple([z.number(), z.number(), z.number()]).nullable(),
	openAlerts: amount,
	panelUpdate: z.string().max(40).nullable(),
	needsSetup: z.boolean()
}) satisfies z.ZodType<ServerFigures>;

/** Open alerts that are told; the count says how many there are. */
const ALERTS = 20;
const TITLE = 300;
export const alertsOut = z
	.array(
		z.object({
			title: z.string().max(TITLE),
			severity: z.enum(SEVERITIES),
			since: z.string().max(40)
		})
	)
	.max(ALERTS) satisfies z.ZodType<ServerAlert[]>;

export async function ownFigures(): Promise<ServerFigures> {
	const s = latestStats();
	const disk = await rootDisk();
	return {
		id: ownIdentity().id,
		version: pkg.version,
		hostname: os.hostname(),
		at: s?.at ?? null,
		uptimeSec: Math.floor(s?.uptimeSec ?? os.uptime()),
		cores: s?.cpu.cores.length ?? os.availableParallelism(),
		cpuPct: s?.cpu.usagePct ?? null,
		memory: s ? { totalBytes: s.memory.totalBytes, usedBytes: s.memory.usedBytes } : null,
		// the same percentage as on that panel's own home page
		disk: { totalBytes: disk.used + disk.free, usedBytes: disk.used },
		load: s?.loadavg ?? null,
		openAlerts: openAlertCount(),
		panelUpdate: updateAttention()?.version ?? null,
		needsSetup: !isSetupDone()
	};
}

/**
 * The open warnings and critical alerts, newest first, in the language notifications are sent in.
 * `full`: whoever reads them is an administrator.
 */
export const ownAlerts = (full = true): ServerAlert[] =>
	getDb()
		.select({
			title: notificationEvent.title,
			body: notificationEvent.body,
			text: notificationEvent.text,
			severity: notificationEvent.severity,
			since: notificationEvent.firedAt
		})
		.from(notificationEvent)
		.where(and(eq(notificationEvent.state, 'firing'), ne(notificationEvent.severity, 'info')))
		.orderBy(desc(notificationEvent.firedAt))
		.limit(ALERTS)
		.all()
		.map(({ title, body, text, ...a }) => ({
			...a,
			title: (full ? title : eventText({ title, body, text }, false).title).slice(0, TITLE)
		}));
