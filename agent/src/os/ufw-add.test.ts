// regression: a rule added behind a wider one that says the opposite is never come to, and the panel
// said "added": a `deny 8080` behind `allow 8000:9000` left the port open. Here a ufw that keeps its
// rules in order the way the real one does (tried against it on Ubuntu 24.04, 2027-01-01).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { portReach } from '../../../src/lib/shared/firewall.ts';

type Held = { spec: string; action: string; comment: string };
const host = vi.hoisted(() => ({
	on: true,
	v4: [] as Held[],
	v6: [] as Held[]
}));
vi.mock('node:fs/promises', async (actual) => ({
	...(await actual<typeof import('node:fs/promises')>()),
	readdir: () => Promise.resolve([])
}));
vi.mock('../exec.ts', () => ({
	exec: (_cmd: string, args: readonly string[]) => {
		const a = [...args];
		const said = (stdout = '') => Promise.resolve({ code: 0, stdout, stderr: '' });
		const line = (r: Held) => {
			const m = /^from (\S+) to any port (\S+)(?: proto (\S+))?$/.exec(r.spec);
			return m ? { to: m[3] ? `${m[2]}/${m[3]}` : m[2], from: m[1] } : { to: r.spec, from: null };
		};
		if (a[0] === 'status') {
			if (!host.on) return said('Status: inactive\n');
			const row = (r: Held, i: number, v6: boolean) => {
				const { to, from } = line(r);
				const mark = v6 && !from ? ' (v6)' : '';
				return `[${String(i + 1).padStart(2)}] ${to}${mark}   ${r.action.toUpperCase()} IN   ${from ?? 'Anywhere'}${mark}${r.comment ? `   # ${r.comment}` : ''}`;
			};
			return said(
				[
					...host.v4.map((r, i) => row(r, i, false)),
					...host.v6.map((r, i) => row(r, host.v4.length + i, true))
				].join('\n')
			);
		}
		if (a[0] === 'show') {
			const seen = new Set<string>();
			return said(
				[...host.v4, ...host.v6]
					.map((r) => `ufw ${r.action} ${r.spec}${r.comment ? ` comment '${r.comment}'` : ''}`)
					.filter((l) => !seen.has(l) && seen.add(l))
					.join('\n')
			);
		}
		const how = ['delete', 'prepend', 'insert'].includes(a[0]!) ? a.shift() : 'add';
		const at = how === 'insert' ? Number(a.shift()) : 0;
		const action = a.shift()!;
		const c = a.indexOf('comment');
		const rule: Held = {
			spec: (c < 0 ? a : a.slice(0, c)).join(' '),
			action,
			comment: c < 0 ? '' : a[c + 1]!
		};
		const from = /^from (\S+)/.exec(rule.spec)?.[1];
		const lists = [
			...(from?.includes(':') ? [] : [host.v4]),
			...(from && !from.includes(':') ? [] : [host.v6])
		];
		for (const list of lists) {
			const old = list.findIndex((r) => r.spec === rule.spec);
			if (how === 'delete') {
				if (old >= 0 && list[old]!.action === action) list.splice(old, 1);
			} else if (how === 'prepend') {
				if (old < 0) list.unshift(rule);
			} else if (old >= 0) {
				// one about the very same is changed in its place, or left alone when told where to go
				if (how === 'add') list[old] = rule;
			} else if (how === 'add') list.push(rule);
			else if (list === host.v4) list.splice(at - 1, 0, rule);
			else if (from) list.splice(at - host.v4.length - 1, 0, rule);
			else {
				// its copy for IPv6 goes before the copy of the rule it went before
				const twin = host.v4[at]?.spec;
				const i = list.findIndex((r) => r.spec === twin);
				list.splice(i < 0 ? list.length : i, 0, rule);
			}
		}
		return said();
	}
}));

import { exec } from '../exec.ts';
import { parseUfwNumbered, ufw } from './ufw.ts';

type Rule = OpParams<'firewall.rule.add'>;
const held = (...rules: string[]) => {
	for (const r of rules) {
		const [action = '', ...spec] = r.split(' ');
		const from = spec[0] === 'from' ? spec[1]! : null;
		const one = { action, spec: spec.join(' '), comment: '' };
		if (!from?.includes(':')) host.v4.push({ ...one });
		if (!from || from.includes(':')) host.v6.push({ ...one });
	}
};
const order = (list: Held[]) => list.map((r) => `${r.action} ${r.spec}`);
const reach = async (port: number) =>
	portReach(parseUfwNumbered((await exec('ufw', ['status', 'numbered'])).stdout), port);
beforeEach(() => Object.assign(host, { on: true, v4: [], v6: [] }));

describe('a new rule stands where it takes effect', () => {
	it.each([
		['allow 8000:9000/tcp', { action: 'deny', port: '8080', proto: 'tcp' }, 8080, 'closed'],
		['allow 80,443/tcp', { action: 'deny', port: '443', proto: 'tcp' }, 443, 'closed'],
		[
			'deny 5432/tcp',
			{ action: 'allow', port: '5432', proto: 'tcp', from: '203.0.113.7' },
			5432,
			'restricted'
		]
	] as [string, Rule, number, string][])('%s, then %o', async (before, rule, port, want) => {
		held(before);
		expect(await ufw.add(rule)).toEqual({ inFront: null });
		expect(await reach(port)).toBe(want);
		expect(order(host.v4)[1]).toBe(before);
		if (!rule.from) expect(order(host.v6)).toEqual(order(host.v4));
	});

	it('limits SSH although a rule for the port lets everybody in', async () => {
		held('allow 22');
		await ufw.add({ action: 'limit', port: '22', proto: 'tcp' });
		expect(order(host.v4)).toEqual(['limit 22/tcp', 'allow 22']);
		expect(order(host.v6)).toEqual(['limit 22/tcp', 'allow 22']);
	});

	it('moves one that was there without effect, whatever it said', async () => {
		held('allow 80,443/tcp', 'allow 443/tcp');
		await ufw.add({ action: 'deny', port: '443', proto: 'tcp' });
		expect(order(host.v4)).toEqual(['deny 443/tcp', 'allow 80,443/tcp']);
		Object.assign(host, { v4: [], v6: [] });
		held('allow 8000:9000/tcp', 'deny 8080/tcp');
		await ufw.add({ action: 'deny', port: '8080', proto: 'tcp' });
		expect(order(host.v4)).toEqual(['deny 8080/tcp', 'allow 8000:9000/tcp']);
	});

	it('goes before the rules of its own family', async () => {
		held('allow 22/tcp', 'deny 5432/tcp');
		const from = '2001:db8::7';
		await ufw.add({ action: 'allow', port: '5432', proto: 'tcp', from });
		const own = `allow from ${from} to any port 5432 proto tcp`;
		expect(order(host.v6)).toEqual(['allow 22/tcp', own, 'deny 5432/tcp']);
		expect(order(host.v4)).toEqual(['allow 22/tcp', 'deny 5432/tcp']);
		// the rules have no numbers while ufw is off
		host.on = false;
		const other = { action: 'allow', port: '5432', proto: 'tcp', from: '2001:db8::8' } as const;
		expect(await ufw.add(other)).toEqual({ inFront: null });
		expect(order(host.v6)[0]).toContain('2001:db8::8');
		await ufw.add({ action: 'allow', port: '5432', proto: 'tcp', from: '203.0.113.7' });
		expect(order(host.v4)[1]).toContain('203.0.113.7');
	});

	it('leaves an exception before it and names it, and is not put before what it does not meet', async () => {
		held('allow 8080/tcp', 'allow 53/udp', 'allow from 203.0.113.7 to any port 9000 proto tcp');
		expect(await ufw.add({ action: 'deny', port: '8000:9000', proto: 'tcp' })).toEqual({
			inFront: { to: '8080/tcp', action: 'ALLOW' }
		});
		expect(order(host.v4).at(-1)).toBe('deny 8000:9000/tcp');
		expect(await ufw.add({ action: 'deny', port: '53', proto: 'tcp' })).toEqual({ inFront: null });
		expect(order(host.v4).at(-1)).toBe('deny 53/tcp');
	});

	it('goes before no rule the VPN keeps', async () => {
		host.v4 = [
			{
				action: 'deny',
				spec: 'from 0.0.0.0/1 to any port 3001 proto tcp',
				comment: 'atc-vpn'
			},
			{ action: 'deny', spec: '3001/tcp', comment: 'atc-vpn' }
		];
		await ufw.add({ action: 'allow', port: '3001', proto: 'tcp', from: '203.0.113.7' });
		expect(order(host.v4).at(-1)).toContain('allow from 203.0.113.7');
	});

	// regression: an allow for one address went in front of a deny of the administrator's, and with it in
	// front of what the VPN keeps shut behind that deny
	it('stays behind, and says so, when the place in front of a rule is in front of the VPN too', async () => {
		const shut = { action: 'deny', spec: '3001/tcp', comment: 'atc-vpn' };
		for (const [on, from] of [
			[true, '203.0.113.7'],
			[true, '2001:db8::7'],
			[false, '203.0.113.7'],
			[false, '2001:db8::7']
		] as const) {
			Object.assign(host, { on, v4: [], v6: [] });
			held('deny 3000:3100/tcp');
			host.v4.push({ ...shut });
			host.v6.push({ ...shut });
			const added = await ufw.add({ action: 'allow', port: '3001', proto: 'tcp', from });
			expect(added).toEqual({ inFront: { to: '3000:3100/tcp', action: 'DENY' } });
			expect(order(from.includes(':') ? host.v6 : host.v4).at(-1)).toContain(from);
		}
	});

	// regression: with the firewall off a rule for an IPv6 address goes to the very top, and a narrower
	// deny that was to stay in front of it fell behind it
	it('does not go over a narrower rule to the top while the firewall is off', async () => {
		held('deny 8080/tcp', 'deny 8000:9000/tcp');
		host.on = false;
		const from = '2001:db8::7';
		const added = await ufw.add({ action: 'allow', port: '8000:9000', proto: 'tcp', from });
		expect(added).toEqual({ inFront: { to: '8000:9000/tcp', action: 'DENY' } });
		expect(order(host.v6)[0]).toBe('deny 8080/tcp');
	});
});
