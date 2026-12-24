import { describe, expect, it } from 'vitest';
import { setupChecks, type SetupFacts } from './setup-checks.js';

const READY: SetupFacts = {
	dbMigrated: true,
	agentUp: true,
	caddyRunning: true,
	domain: 'panel.example.com',
	tls: true,
	cert: { kind: 'valid', notAfter: '2027-03-01T00:00:00.000Z' },
	twoFactor: true,
	backupScheduled: true,
	enabledChannels: 1
};
const states = (f: Partial<SetupFacts>) =>
	Object.fromEntries(setupChecks({ ...READY, ...f }).map((c) => [c.id, c.state]));

describe('setup checks', () => {
	it('a finished setup has no open row and no button', () => {
		const rows = setupChecks(READY);
		expect(rows.every((r) => r.state === 'ok' && r.href === null)).toBe(true);
	});
	it('a panel on its IP address lacks both the domain and HTTPS', () => {
		const s = states({ domain: null, tls: false, cert: { kind: 'none', notAfter: null } });
		expect(s.domain).toBe('todo');
		expect(s.https).toBe('todo');
	});
	// audit 2026-12-23: HTTPS was a matter of a domain alone. Under the address Caddy's own
	// authority signs and renews: nothing to wait for, and the domain stays the open row
	it('a panel on its IP address may have HTTPS without the domain', () => {
		const s = states({ domain: null, tls: true, cert: { kind: 'none', notAfter: null } });
		expect(s.domain).toBe('todo');
		expect(s.https).toBe('ok');
	});
	it('HTTPS counts only with a valid certificate', () => {
		expect(states({ cert: { kind: 'renewal_due', notAfter: null } }).https).toBe('todo');
		expect(states({ cert: { kind: 'expired', notAfter: null } }).https).toBe('error');
		expect(states({ cert: { kind: 'unknown', notAfter: null } }).https).toBe('unknown');
		expect(states({ tls: false, cert: { kind: 'none', notAfter: null } }).https).toBe('todo');
	});
	it('an unreachable agent leaves Caddy unknown instead of stopped', () => {
		const s = states({ agentUp: false, caddyRunning: null });
		expect(s.agent).toBe('error');
		expect(s.caddy).toBe('unknown');
	});
	it('every open row that a page can fix links to it', () => {
		const open = setupChecks({
			...READY,
			twoFactor: false,
			backupScheduled: false,
			enabledChannels: 0
		});
		expect(open.filter((r) => r.state === 'todo').map((r) => r.href)).toEqual([
			'/settings?tab=security',
			'/backups?tab=plan',
			'/notifications?tab=channels'
		]);
	});
});
