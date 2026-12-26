// Which host ports are taken: published by containers, reserved by hosted apps, or simply in use.
import { connect, createServer } from 'node:net';
import { allocatePort, listApps } from '#lib/server/apps/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';

/** Whether something listens on a TCP port of this server. Privileged ports cannot be bound by the
 * panel account, so a refused bind falls back to a connection attempt. */
export function portListening(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const probe = createServer();
		probe.once('error', (e: NodeJS.ErrnoException) => {
			if (e.code === 'EADDRINUSE') return resolve(true);
			const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
			const done = (busy: boolean) => {
				socket.destroy();
				resolve(busy);
			};
			socket.once('connect', () => done(true));
			socket.once('timeout', () => done(false));
			socket.once('error', () => done(false));
		});
		probe.listen({ host: '127.0.0.1', port, exclusive: true }, () =>
			probe.close(() => resolve(false))
		);
	});
}

type PortRow = { ports: readonly { host: number | null; proto: string }[] };

export const containerPorts = (containers: readonly PortRow[], proto?: string): number[] =>
	containers.flatMap((c) =>
		c.ports.flatMap((p) => (p.host && (!proto || p.proto === proto) ? [p.host] : []))
	);

/** Ports of the range something else listens on, as far as the first free one: what a new app skips. */
export async function busyPorts(taken: readonly number[]): Promise<number[]> {
	const busy: number[] = [];
	for (;;) {
		const port = allocatePort([...taken, ...busy]);
		if (!(await portListening(port))) return busy;
		busy.push(port);
	}
}

/**
 * Ports set aside for the stand-ins of deploys, by app: from the moment one is chosen, not from the
 * moment something listens there. Two deploys at once were given the same (review 2026-12-26). In
 * the settings too, as the process outlives a panel that ends in the middle of a deploy: its port
 * stays closed like the app's own until that process is gone.
 */
const setAside = new Map<string, number>();
export const setAsidePorts = (): { id: string; port: number }[] =>
	[...setAside].map(([id, port]) => ({ id, port }));
export const isSetAside = (appId: string): boolean => setAside.has(appId);

const written = (db: Db): Record<string, number> => getSetting('standby_ports', db) ?? {};
export function setAsideFor(appId: string, port: number, db: Db = getDb()): void {
	setAside.set(appId, port);
	setSetting('standby_ports', { ...written(db), [appId]: port }, db);
}
export function releasePort(appId: string, db: Db = getDb()): void {
	setAside.delete(appId);
	const { [appId]: known, ...others } = written(db);
	if (known === undefined) return;
	if (Object.keys(others).length) setSetting('standby_ports', others, db);
	else deleteSetting('standby_ports', db);
}
/** Boot, before the rules of the VPN are applied. */
export function resumeSetAside(db: Db = getDb()): void {
	for (const [appId, port] of Object.entries(written(db))) setAside.set(appId, port);
}

/** A port no app, and nothing else on the server, uses; the app's until `releasePort`. */
export async function reservePort(appId: string, db: Db = getDb()): Promise<number> {
	const tried: number[] = [];
	for (;;) {
		const others = setAsidePorts().filter((p) => p.id !== appId);
		const own = listApps(db).map((a) => a.port);
		const port = allocatePort([...own, ...others.map((p) => p.port), ...tried]);
		// before the look, which others do not wait for
		setAsideFor(appId, port, db);
		if (!(await portListening(port))) return port;
		tried.push(port);
	}
}

/** The ports of the apps, and those set aside for their stand-ins. */
export const appPorts = (): number[] => [
	...listApps().map((a) => a.port),
	...setAsidePorts().map((p) => p.port)
];
