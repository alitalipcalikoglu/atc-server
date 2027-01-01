// The firewall of the server, and changes that go back by themselves unless they are kept.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { portReach, ruleCovers } from '../../../src/lib/shared/firewall.ts';
import { ruleLetsIn, ruleRefuses } from '../../../src/lib/shared/undo.ts';
import { cleanup } from '../cancel.ts';
import { log } from '../log.ts';
import { platform } from '../os/index.ts';
import { SSH_RULE } from '../os/sshd.ts';
import { sshdConfig } from '../sshd-settings.ts';
import { ackUndone, arm, keep, onUndo, undo, undoState } from '../undo.ts';
import { defineOp } from './registry.ts';
import { VPN_TAG } from './vpn-guards.ts';

/** Null when they cannot be read, which is not "none". */
const sshPortsNow = (): Promise<number[] | null> =>
	sshdConfig().then(
		(c) => c.ports,
		(err: unknown) => {
			log.warn({ err }, 'the SSH ports could not be read');
			return null;
		}
	);

async function firewallStatus(): Promise<OpResult<'firewall.status'>> {
	const { firewall } = platform();
	const sshPorts = (await sshPortsNow()) ?? [];
	return {
		tool: firewall.name,
		...(await firewall.status()),
		sshPorts,
		...(await undoState('firewall'))
	};
}

/**
 * Runs a change to the firewall that can shut somebody out on trial (undo.ts): the firewall as it
 * is now is what comes back unless the change is kept. One that is off refuses nobody, whatever
 * its rules say; turning it on is a change on trial of its own.
 *
 * One that fails may be half made: a rule is deleted for IPv6 and for IPv4 by itself. The firewall
 * is put back at once then, also when the op was cancelled; if even that fails, the trial goes on
 * and its end tries again (it used to be called off, and nothing came back). One that is not risky
 * is put back in the same way, without a trial: a rule to let in may replace an older one first.
 */
async function onTrial<T>(risky: boolean, change: () => Promise<T>): Promise<T> {
	const { firewall } = platform();
	if (!risky && !(await firewall.status()).active) return change();
	const before = await firewall.snapshot();
	// where SSH listens as the trial begins: only a port it moves to after this is let in at the end.
	// Not known: none is, or a port its owner had shut would be opened as one it moved to
	const sshPorts = risky ? await sshPortsNow() : null;
	const armed = risky
		? await arm('firewall', { ...(before as object), ...(sshPorts && { sshPorts }) })
		: null;
	try {
		return await change();
	} catch (e) {
		await cleanup(async () => {
			await firewall.restore(before);
			await armed?.cancel();
		}).catch((err: unknown) =>
			log.error({ err }, 'a firewall change that failed was not put back; a trial of it goes on')
		);
		throw e;
	}
}

/**
 * The firewall from before a change, in front of the SSH of now: a port SSH moved to while the trial
 * ran had its rule in what goes, and nobody could sign in any more. One it listened on before the
 * trial is as the rules of then had it, shut by its owner or not. One that only the VPN reaches, or
 * that the VPN shuts, stays as it is.
 */
async function letSshIn(before: readonly number[]): Promise<void> {
	const { firewall } = platform();
	for (const port of ((await sshPortsNow()) ?? []).filter((p) => !before.includes(p))) {
		const { active, rules, defaultIncoming } = await firewall.status();
		if (!active) return;
		const byVpn = rules.some((r) => r.comment === VPN_TAG && ruleCovers(r, port));
		if (byVpn || portReach(rules, port, defaultIncoming) !== 'closed') continue;
		await firewall.add({ action: 'allow', port: String(port), proto: 'tcp', comment: SSH_RULE });
		log.warn({ port }, 'SSH is let in on the port it moved to meanwhile');
	}
}

/** The rules in force, as a person reads them; those the VPN keeps are not among them. */
async function rulesInForce(): Promise<string[]> {
	const { rules } = await platform().firewall.status();
	const text = rules
		.filter((r) => r.comment !== VPN_TAG)
		.map((r) => `${r.action} ${r.to}${r.from === 'Anywhere' ? '' : ` ← ${r.from}`}`);
	return [...new Set(text)];
}

onUndo('firewall', async (snapshot) => {
	const had = await rulesInForce().catch((): string[] => []);
	// (not written down when they could not be read, nor by an older agent)
	const { sshPorts, ...before } = snapshot as { sshPorts?: number[] };
	await platform().firewall.restore(before);
	if (sshPorts) await letSshIn(sshPorts);
	const now = await rulesInForce().catch(() => had);
	// harmless ones that were added during the trial go too: they are named
	return { gone: had.filter((r) => !now.includes(r)).slice(0, 20) };
});

defineOp('firewall.status', firewallStatus);

defineOp('firewall.set', async ({ active }) => {
	const { firewall } = platform();
	if (!(await firewall.status()).installed)
		throw new AgentError('not_found', `${firewall.name} is not installed`);
	if (active) {
		const { ports } = await sshdConfig();
		// one that is on already changes nothing by being turned on
		const wasOn = (await firewall.status()).active;
		await onTrial(!wasOn, () => firewall.enable(ports));
		log.warn({ ports }, 'firewall enabled');
	} else {
		await firewall.disable();
		// what waited would turn it on again when its time is over, against what was just asked for
		await keep('firewall');
		log.warn('firewall disabled');
	}
	return { ok: true as const, active: (await firewall.status()).active };
});

defineOp('firewall.rule.add', async (rule) => {
	const { firewall } = platform();
	const on = (await firewall.status()).active;
	const { inFront } = await onTrial(on && ruleRefuses(rule.action), () => firewall.add(rule));
	return { ok: true as const, ...(inFront && { inFront }) };
});

defineOp('firewall.rule.delete', async ({ num }) => {
	const { firewall } = platform();
	// listed only while it is on
	const rule = (await firewall.status()).rules.find((r) => r.num === num);
	await onTrial(rule !== undefined && ruleLetsIn(rule.action), () => firewall.remove(num));
	return { ok: true as const };
});

defineOp('undo.keep', async ({ area }) => ({ ok: true as const, kept: await keep(area) }));
defineOp('undo.now', async ({ area }) => ({
	ok: true as const,
	undone: (await undo(area, false)) !== 'none'
}));
defineOp('undo.ack', async ({ area }) => {
	await ackUndone(area);
	return { ok: true as const };
});
