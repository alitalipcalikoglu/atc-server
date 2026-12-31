// The processes of the server.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { defineOp } from './registry.ts';
import { readFile } from 'node:fs/promises';

// ---- processes ---------------------------------------------------------------------------------
export function parsePs(text: string) {
	const rows: {
		pid: number;
		ppid: number;
		user: string;
		cpuPct: number;
		memPct: number;
		rssBytes: number;
		elapsed: string;
		state: string;
		command: string;
		args: string;
	}[] = [];
	for (const line of text.split('\n').slice(1)) {
		const m =
			/^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(
				line
			);
		if (!m) continue;
		rows.push({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			user: m[3]!,
			cpuPct: Number(m[4]),
			memPct: Number(m[5]),
			rssBytes: Number(m[6]) * 1024,
			elapsed: m[7]!,
			state: m[8]!,
			command: m[9]!,
			args: (m[10] ?? '').slice(0, 300)
		});
	}
	return rows;
}

const PS_SORT_KEYS = {
	cpu: '%cpu',
	mem: '%mem',
	pid: 'pid',
	user: 'user',
	rss: 'rss',
	elapsed: 'etime',
	command: 'comm'
} as const;

/**
 * When a process began, in ticks since the server started (field 22 of its `stat`): a number is given
 * out again, this never. Null: it is gone.
 */
export async function startOf(pid: number): Promise<string | null> {
	const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
	// its name is in brackets and may hold spaces and brackets itself
	return (
		stat
			?.slice(stat.lastIndexOf(')') + 2)
			.split(' ')[19]
			?.trim() ?? null
	);
}

defineOp('system.processes', async ({ sort, order, limit }) => {
	const r = await exec('ps', [
		'-eo',
		'pid,ppid,user:32,%cpu,%mem,rss,etime,stat,comm,args',
		`--sort=${order === 'desc' ? '-' : ''}${PS_SORT_KEYS[sort]}`
	]);
	const rows = parsePs(r.stdout).slice(0, limit);
	return {
		processes: await Promise.all(
			rows.map(async (p) => {
				const start = await startOf(p.pid);
				return start === null ? p : { ...p, start };
			})
		)
	};
});

defineOp('process.kill', async ({ pid, signal, start }) => {
	if (pid === process.pid) throw new AgentError('forbidden', 'refusing to kill the agent');
	// the page may be minutes old
	if (start !== undefined && (await startOf(pid)) !== start)
		throw new AgentError('not_found', `no process ${pid}`);
	try {
		process.kill(pid, `SIG${signal}`);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === 'ESRCH') throw new AgentError('not_found', `no process ${pid}`);
		throw new AgentError('exec_failed', `kill ${pid}: ${code ?? String(e)}`);
	}
	return { ok: true as const };
});
