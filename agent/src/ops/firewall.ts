// The firewall of the server, and changes that go back by themselves unless they are kept.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { ruleLetsIn, ruleRefuses } from '../../../src/lib/shared/undo.ts';
import { log } from '../log.ts';
import { platform } from '../os/index.ts';
import { sshdConfig } from '../sshd-settings.ts';
import { ackUndone, arm, keep, onUndo, undo, undoState } from '../undo.ts';
import { defineOp } from './registry.ts';

async function firewallStatus(): Promise<OpResult<'firewall.status'>> {
	const { firewall } = platform();
	const sshPorts = await sshdConfig().then(
		(c) => c.ports,
		(err: unknown) => {
			log.warn({ err }, 'the SSH ports could not be read');
			return [];
		}
	);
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
 */
async function onTrial<T>(risky: boolean, change: () => Promise<T>): Promise<T> {
	const { firewall } = platform();
	if (!risky) return change();
	const armed = await arm('firewall', await firewall.snapshot());
	try {
		return await change();
	} catch (e) {
		await armed.cancel();
		throw e;
	}
}
onUndo('firewall', (snapshot) => platform().firewall.restore(snapshot));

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
		log.warn('firewall disabled');
	}
	return { ok: true as const, active: (await firewall.status()).active };
});

defineOp('firewall.rule.add', async (rule) => {
	const { firewall } = platform();
	const on = (await firewall.status()).active;
	await onTrial(on && ruleRefuses(rule.action), () => firewall.add(rule));
	return { ok: true as const };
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
