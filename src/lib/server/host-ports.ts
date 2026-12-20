// Which host ports are taken: published by containers, reserved by hosted apps, or simply in use.
import { connect, createServer } from 'node:net';
import { allocatePort, listApps } from '#lib/server/apps.js';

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

export const appPorts = (): number[] => listApps().map((a) => a.port);
