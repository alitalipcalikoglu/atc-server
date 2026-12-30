// The rules the panel keeps under a tag (the VPN's), against a stand-in for ufw that holds rules by
// what they match, the way `ufw show added` prints them.
import { describe, expect, it } from 'vitest';
import { addedSpecs, applyTagged, type TaggedIo } from './ufw.ts';
import type { TaggedRule } from './types.ts';

const TAG = 'atc-vpn';
const guard: TaggedRule = { action: 'deny', port: 3001, proto: 'tcp', first: true };
const ali: TaggedRule = { ...guard, action: 'allow', iface: 'wg0', from: '10.88.0.2' };
const veli: TaggedRule = { ...ali, from: '10.88.0.3' };
const link: TaggedRule = { action: 'allow', port: 51820, proto: 'udp' };
const HALF = (h: string) => `deny from ${h} to any port 3001 proto tcp`;
const GUARD = [HALF('0.0.0.0/1'), HALF('128.0.0.0/1')];
const ALI = 'allow in on wg0 from 10.88.0.2 to any port 3001 proto tcp';

function fakeUfw() {
	let record: TaggedRule[] | null = null;
	const state = {
		held: [] as string[],
		ran: [] as string[],
		/** deletes of these exit with 1 and leave the rule */
		stuck: new Set<string>(),
		/** deletes of these say 0 and leave the rule */
		deaf: new Set<string>(),
		/** deletes of these exit with 1 although the rule went */
		grumpy: new Set<string>(),
		unreadable: false,
		v6: false
	};
	const io: TaggedIo = {
		read: () => Promise.resolve(record),
		write: (_tag, rules) => {
			record = [...rules];
			return Promise.resolve();
		},
		clear: () => {
			state.held.splice(0);
			return Promise.resolve();
		},
		any: () => Promise.resolve(state.held.length > 0),
		v6: () => Promise.resolve(state.v6),
		added: () =>
			state.unreadable
				? Promise.reject(new Error('ufw: another process holds the lock'))
				: Promise.resolve(
						"Added user rules (see 'ufw status' for running firewall):\n" +
							state.held.map((h) => `ufw ${h} comment '${TAG}'\n`).join('')
					),
		run: (args) => {
			state.ran.push(args.join(' '));
			if (args[0] === '--force') {
				const spec = args.slice(2).join(' ');
				if (state.stuck.has(spec)) return Promise.reject(new Error('ufw exited with 1'));
				if (state.deaf.has(spec)) return Promise.resolve();
				const at = state.held.indexOf(spec);
				if (at >= 0) state.held.splice(at, 1);
				return state.grumpy.has(spec)
					? Promise.reject(new Error('ufw exited with 1'))
					: Promise.resolve();
			}
			const top = args[0] === 'insert' || args[0] === 'prepend';
			const rule = args[0] === 'insert' ? args.slice(2) : args.slice(top ? 1 : 0);
			const spec = rule.slice(0, rule.lastIndexOf('comment')).join(' ');
			// as ufw does: one rule for what is matched, and what it does with it is not looked at
			const matched = (x: string) => x.slice(x.indexOf(' '));
			const same = state.held.findIndex((h) => matched(h) === matched(spec));
			if (same >= 0) {
				if (!top) state.held[same] = spec;
				return Promise.resolve();
			}
			if (top) state.held.unshift(spec);
			else state.held.push(spec);
			return Promise.resolve();
		}
	};
	return { io, state, record: () => record };
}
const deletes = (ran: string[]) => ran.filter((c) => c.startsWith('--force delete '));

describe('the rules of a tag', () => {
	it('reads what ufw holds as the agent writes it', () => {
		expect([
			...addedSpecs(
				"Added user rules (see 'ufw status' for running firewall):\nufw allow in on wg0 from 10.88.0.3 to any port 18091 proto tcp comment 'atc-vpn'\nufw deny 18091/tcp comment 'atc-vpn'\nufw allow 80,443/tcp comment 'web (atc)'\nufw allow 2222/tcp\n"
			)
		]).toEqual([
			'allow in on wg0 from 10.88.0.3 to any port 18091 proto tcp',
			'deny 18091/tcp',
			'allow 80,443/tcp',
			'allow 2222/tcp'
		]);
	});

	it('adds what is new before it deletes what is no longer wanted', async () => {
		const { io, state, record } = fakeUfw();
		await applyTagged(io, TAG, [ali, guard, link]);
		expect(state.held).toEqual([ALI, ...GUARD, 'allow 51820/udp']);
		state.ran.splice(0);
		await applyTagged(io, TAG, [veli, guard, link]);
		expect(state.ran[0]).toContain('10.88.0.3');
		expect(deletes(state.ran)).toEqual([`--force delete ${ALI}`]);
		expect(state.held).not.toContain(ALI);
		expect(record()).toEqual([veli, guard, link]);
	});

	// regression: exit 1 counted as "it was not there": the rule stayed in force, left the
	// record, and no later change looked for it; the device kept its way in
	it('keeps a rule it could not delete in the record, fails, and tries again the next time', async () => {
		const { io, state, record } = fakeUfw();
		await applyTagged(io, TAG, [ali, guard, link]);
		state.stuck.add(ALI);
		await expect(applyTagged(io, TAG, [guard, link])).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { reason: 'firewall_rules_kept', rules: [ALI] }
		});
		expect(record()).toEqual([guard, link, ali]);
		expect(state.held).toContain(ALI);

		state.stuck.clear();
		state.ran.splice(0);
		await applyTagged(io, TAG, [guard, link]);
		expect(deletes(state.ran)).toEqual([`--force delete ${ALI}`]);
		expect(state.held).toEqual([...GUARD, 'allow 51820/udp']);
		expect(record()).toEqual([guard, link]);
	});

	it('does not take the word of ufw for it: a rule still held after a quiet delete is kept too', async () => {
		const { io, state, record } = fakeUfw();
		await applyTagged(io, TAG, [ali, guard]);
		state.deaf.add(ALI);
		await expect(applyTagged(io, TAG, [guard])).rejects.toMatchObject({
			detail: { reason: 'firewall_rules_kept' }
		});
		expect(record()).toEqual([guard, ali]);
	});

	it('goes by the answer of each delete when the rules cannot be read', async () => {
		const { io, state, record } = fakeUfw();
		await applyTagged(io, TAG, [ali, veli, guard]);
		state.stuck.add(ALI);
		state.unreadable = true;
		await expect(applyTagged(io, TAG, [guard])).rejects.toMatchObject({
			detail: { rules: [ALI] }
		});
		expect(record()).toEqual([guard, ali]);
	});

	it('is content when the rule is gone, whatever the delete said', async () => {
		const { io, state, record } = fakeUfw();
		await applyTagged(io, TAG, [ali, guard]);
		state.grumpy.add(ALI);
		await applyTagged(io, TAG, [guard]);
		expect(record()).toEqual([guard]);
		expect(state.held).toEqual(GUARD);
	});

	// regression: with `allow 3001/tcp` there ufw skipped the deny and said 0: a port for the VPN
	// alone, SSH above all, stayed open to everybody
	it('closes a port a rule lets everybody in to, and leaves that rule', async () => {
		const { io, state } = fakeUfw();
		state.v6 = true;
		await io.write(TAG, []);
		state.held.push('allow 3001/tcp');
		await applyTagged(io, TAG, [ali, guard]);
		const six = [HALF('::/1'), HALF('8000::/1')];
		expect(state.held).toEqual([ALI, ...GUARD, ...six, 'allow 3001/tcp']);
		// added again by somebody: it does not take the place of the deny
		await io.run(['allow', '3001/tcp', 'comment', 'x']);
		expect(state.held).toEqual([ALI, ...GUARD, ...six, 'allow 3001/tcp']);
		await applyTagged(io, TAG, []);
		expect(state.held).toEqual(['allow 3001/tcp']);
	});

	it('puts the halves in the place of the whole deny of an earlier agent', async () => {
		const { io, state } = fakeUfw();
		await io.write(TAG, [ali, guard]);
		state.held.push(ALI, 'deny 3001/tcp', 'allow 22/tcp');
		await applyTagged(io, TAG, [ali, guard]);
		// the device let in still stands above them
		expect(state.held).toEqual([ALI, ...GUARD, 'allow 22/tcp']);
		state.ran.splice(0);
		await applyTagged(io, TAG, [ali, guard]);
		expect(state.ran).toEqual([]);
	});

	it('starts from nothing when what was set before is not known', async () => {
		const { io, state } = fakeUfw();
		state.held.push('deny 9/tcp');
		await applyTagged(io, TAG, [guard]);
		expect(state.held).toEqual(GUARD);
	});
});
