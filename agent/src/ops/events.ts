// What changes on its own, as it happens: systemd units (from the manager's own journal lines,
// which every unit change writes, a crash a moment after a start included) and Docker containers
// (`docker events`). Nothing is polled; the op runs only while the panel follows it, which it does
// only while a browser listens.
import { spawn, type ChildProcess } from 'node:child_process';
import { defineOp, type OpContext } from './registry.ts';
import { exec } from '../exec.ts';
import { hasProgram } from '../os/files.ts';
import { parseShow } from './services.ts';
import { PM2_HOME } from './pm2.ts';
import { existsSync } from 'node:fs';
import { VPN_CONNECTED_SECONDS, VPN_INTERFACE } from '../../../src/lib/shared/vpn.ts';

const SYSTEMCTL_ENV = { SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };
/** A unit's lines come in bursts (stopping, stopped, starting…): its state is read once after. */
const SETTLE_MS = 300;
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/** Lifecycle actions that change what a container list shows; exec and attach noise is not. */
const CONTAINER_ACTIONS = new Set([
	'create',
	'start',
	'restart',
	'stop',
	'die',
	'kill',
	'oom',
	'pause',
	'unpause',
	'destroy',
	'rename',
	'health_status'
]);

/**
 * The unit a line of the systemd manager's journal is about, if the line tells a change of its
 * state (started, stopped, failed, exited: those carry a message id or a job). Other lines about a
 * unit are not: reading the unit can itself make the manager write one (a finished update's
 * transient unit, "Failed to open /run/systemd/transient/…"), which then repeated every second.
 */
export function unitOfJournalLine(line: string): string | null {
	try {
		const e = JSON.parse(line) as { UNIT?: unknown; MESSAGE_ID?: unknown; JOB_TYPE?: unknown };
		if (!e.MESSAGE_ID && !e.JOB_TYPE) return null;
		return typeof e.UNIT === 'string' && e.UNIT.length > 0 && e.UNIT.length <= 256 ? e.UNIT : null;
	} catch {
		return null;
	}
}

/** A line of pm2's own log about an app (`App [shop:0] exited with code [1]…`), if any. */
export function pm2Change(line: string): { app: string; event: string } | null {
	const m = /App \[([^\]:]{1,200}):\d+\] (exited|starting|online|will restart|stopped)/.exec(line);
	if (m?.[1] && m[2]) return { app: m[1], event: m[2] };
	const app = /Stopping app:(\S{1,200})/.exec(line)?.[1];
	return app ? { app, event: 'stopping' } : null;
}

/**
 * The VPN devices (public keys) counted as connected, from `wg show <if> latest-handshakes`
 * (`<key>\t<unix seconds>` lines; 0 = never).
 */
export function connectedPeers(text: string, nowSec: number): string[] {
	return text
		.split('\n')
		.map((l) => l.trim().split(/\s+/))
		.flatMap(([key, at]) =>
			key && Number(at) > 0 && nowSec - Number(at) <= VPN_CONNECTED_SECONDS ? [key] : []
		)
		.sort();
}

/** WireGuard tells nobody about handshakes: while a page listens they are read this often. */
const VPN_EVERY_MS = 15_000;

export type ContainerChange = { id: string; name: string; action: string; project: string | null };

/** A `docker events --format '{{json .}}'` line, when it changes a container's state. */
export function containerChange(line: string): ContainerChange | null {
	try {
		const e = JSON.parse(line) as {
			Type?: string;
			Action?: string;
			Actor?: { ID?: string; Attributes?: Record<string, string> };
		};
		if (e.Type !== 'container' || typeof e.Action !== 'string') return null;
		// "health_status: healthy" → "health_status"
		const action = (e.Action.split(':')[0] ?? '').trim();
		if (!CONTAINER_ACTIONS.has(action)) return null;
		const attrs = e.Actor?.Attributes ?? {};
		return {
			id: e.Actor?.ID ?? '',
			name: attrs.name ?? '',
			action: action === 'health_status' ? e.Action.replace(/\s+/g, ' ').trim() : action,
			project: attrs['com.docker.compose.project'] ?? null
		};
	} catch {
		return null;
	}
}

/** Runs `cmd` for as long as the op does, line by line; restarts it with a growing pause. */
function follow(
	cmd: string,
	args: string[],
	onLine: (line: string) => void,
	signal: AbortSignal
): void {
	let delay = BACKOFF_START_MS;
	let child: ChildProcess | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const start = (): void => {
		if (signal.aborted) return;
		const started = Date.now();
		child = spawn(cmd, args, {
			env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...SYSTEMCTL_ENV },
			stdio: ['ignore', 'pipe', 'ignore']
		});
		let buf = '';
		child.stdout?.setEncoding('utf8');
		child.stdout?.on('data', (chunk: string) => {
			buf += chunk;
			// a line longer than this is not one of ours; drop it rather than grow
			if (buf.length > 1_000_000) buf = '';
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				onLine(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
			}
		});
		child.on('error', () => undefined);
		child.on('close', () => {
			child = null;
			if (signal.aborted) return;
			// a source that ran for a while starts over quickly; one that keeps failing waits longer
			delay =
				Date.now() - started > 60_000 ? BACKOFF_START_MS : Math.min(delay * 2, BACKOFF_MAX_MS);
			timer = setTimeout(start, delay);
		});
	};
	signal.addEventListener(
		'abort',
		() => {
			clearTimeout(timer);
			child?.kill('SIGTERM');
		},
		{ once: true }
	);
	start();
}

defineOp('events.follow', async (_p, ctx: OpContext) => {
	const { signal } = ctx;
	const waiting = new Map<string, ReturnType<typeof setTimeout>>();
	const readUnit = async (name: string): Promise<void> => {
		try {
			const r = await exec(
				'systemctl',
				['show', '-p', 'Id,ActiveState,SubState,UnitFileState,LoadState', '--', name],
				{ env: SYSTEMCTL_ENV, timeoutMs: 10_000 }
			);
			const p = parseShow(r.stdout);
			if (signal.aborted || !p.Id) return;
			ctx.emit('log', {
				type: 'unit',
				name: p.Id,
				active: p.ActiveState ?? '',
				sub: p.SubState ?? '',
				enabled: p.UnitFileState ?? 'unknown',
				load: p.LoadState ?? ''
			});
		} catch {
			// a unit removed meanwhile: nothing to tell
		}
	};
	follow(
		'journalctl',
		['--follow', '--lines=0', '--output=json', '_PID=1'],
		(line) => {
			const unit = unitOfJournalLine(line);
			if (!unit) return;
			clearTimeout(waiting.get(unit));
			waiting.set(
				unit,
				setTimeout(() => {
					waiting.delete(unit);
					void readUnit(unit);
				}, SETTLE_MS)
			);
		},
		signal
	);
	// pm2's own log: an app that crashes or is restarted by pm2 (one PM2_HOME, see pm2.ts)
	follow(
		'tail',
		['-F', '-n', '0', `${PM2_HOME}/pm2.log`],
		(line) => {
			const change = pm2Change(line);
			if (change) ctx.emit('log', { type: 'pm2', ...change });
		},
		signal
	);
	// a device that connects or drops: the VPN tab's "connected" follows
	let connected = '';
	const vpnTimer = setInterval(() => {
		if (!existsSync(`/sys/class/net/${VPN_INTERFACE}`)) return;
		exec('wg', ['show', VPN_INTERFACE, 'latest-handshakes'], { timeoutMs: 5000 })
			.then((r) => {
				const now = connectedPeers(r.stdout, Math.floor(Date.now() / 1000)).join(',');
				if (now !== connected && !signal.aborted) ctx.emit('log', { type: 'vpn' });
				connected = now;
			})
			.catch(() => undefined);
	}, VPN_EVERY_MS);
	signal.addEventListener('abort', () => clearInterval(vpnTimer), { once: true });
	if (await hasProgram('docker'))
		follow(
			'docker',
			['events', '--format', '{{json .}}', '--filter', 'type=container'],
			(line) => {
				const change = containerChange(line);
				if (change) ctx.emit('log', { type: 'container', ...change });
			},
			signal
		);
	await new Promise<void>((resolve) =>
		signal.addEventListener('abort', () => resolve(), { once: true })
	);
	for (const t of waiting.values()) clearTimeout(t);
	return { ended: true as const };
});
