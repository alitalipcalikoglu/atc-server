// What a refusal of the agent says in the language of the reader, from the detail it carries. The two
// readers of its frames (client.ts, stream.ts) make their error here.
import { formatBytes } from '#lib/format.js';
import { noSpaceText } from '#lib/server/platform/room.js';
import * as m from '#lib/paraglide/messages.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

/** The agent refused an op because another one changes the same resource: said for the page. */
function resourceBusyText(detail: unknown): string | null {
	const r = (detail as { resource?: unknown } | null | undefined)?.resource;
	if (typeof r !== 'string') return null;
	return m.agent_error_resource_busy({ name: r });
}

/** The agent refused an op it has no room for now. */
const busyText = (detail: unknown): string =>
	(detail as { leftover?: unknown } | null | undefined)?.leftover === true
		? m.agent_error_leftover()
		: m.agent_error_busy();

function spaceText(detail: unknown): string | null {
	const d = (
		detail as {
			disk?: { path?: unknown; free?: unknown; need?: unknown; tight?: unknown };
		} | null
	)?.disk;
	if (typeof d?.path !== 'string' || typeof d.free !== 'number' || typeof d.need !== 'number')
		return null;
	return noSpaceText({
		path: d.path,
		free: d.free,
		need: d.need,
		...(d.tight === 'inodes' ? { tight: 'inodes' as const } : {})
	});
}

/** The agent did not begin work the server has too little memory for (agent/src/memory-guard.ts). */
function memoryText(detail: unknown): string | null {
	const d = (detail as { memory?: { free?: unknown; need?: unknown; total?: unknown } } | null)
		?.memory;
	if (typeof d?.free !== 'number' || typeof d.need !== 'number' || typeof d.total !== 'number')
		return null;
	return m.agent_error_no_memory({
		free: formatBytes(d.free),
		need: formatBytes(d.need),
		total: formatBytes(d.total)
	});
}

/** The agent did not read a path because the disk it is on does not answer. */
function deadDiskText(detail: unknown): string | null {
	const path = (detail as { deadDisk?: unknown } | null)?.deadDisk;
	return typeof path === 'string' ? m.agent_error_dead_disk({ path }) : null;
}

/** The agent did not take a Node release because of the signature on its list of sums. */
function signatureText(detail: unknown): string | null {
	const d = detail as { reason?: unknown; why?: unknown; version?: unknown; key?: unknown } | null;
	if (d?.reason !== 'signature') return null;
	const version = typeof d.version === 'string' ? d.version : '';
	if (d.why === 'unknown_key')
		return m.agent_error_node_key_unknown({
			version,
			key: typeof d.key === 'string' ? d.key : '?'
		});
	if (d.why === 'missing') return m.agent_error_node_unsigned({ version });
	if (d.why === 'no_verifier') return m.agent_error_node_no_verifier({ version });
	return m.agent_error_node_signature_bad({ version });
}

/** An account could not be deleted: whether it can sign in as before or is left shut out. */
function accountKeptText(detail: unknown): string | null {
	const k = (detail as { accountKept?: { name: string; why: string; shut: string | null } } | null)
		?.accountKept;
	if (!k) return null;
	return k.shut === null
		? m.agent_error_account_kept({ name: k.name, why: k.why })
		: m.agent_error_account_shut({ name: k.name, why: k.why, left: k.shut });
}

/** Some of what was to be deleted is gone and some is not: which, as far as names fit in a message. */
function partlyDeletedText(detail: unknown): string | null {
	const p = (detail as { partly?: Partly } | null | undefined)?.partly;
	if (!p) return null;
	const some = (names: string[], all: number) =>
		names.slice(0, 5).join(', ') + (all > 5 ? ` (+${all - 5})` : '');
	return m.agent_error_partly_deleted({
		deleted: p.counts.deleted ? some(p.deleted, p.counts.deleted) : '-',
		left: some(
			p.left.map((l) => l.why),
			p.counts.left
		)
	});
}
type Partly = {
	deleted: string[];
	left: { path: string; why: string }[];
	counts: { deleted: number; left: number };
};

/** The error of an answer that is one: in words where the detail says enough, else as it came. */
export function agentErrorOf(error: Pick<AgentError, 'code' | 'message' | 'detail'>): AgentError {
	const { code, message, detail } = error;
	const said =
		code === 'busy'
			? busyText(detail)
			: code === 'no_space'
				? spaceText(detail)
				: (memoryText(detail) ??
					resourceBusyText(detail) ??
					deadDiskText(detail) ??
					signatureText(detail) ??
					partlyDeletedText(detail) ??
					accountKeptText(detail));
	return new AgentError(code, said ?? message, detail);
}
