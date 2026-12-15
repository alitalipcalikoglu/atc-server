import { describe, expect, it } from 'vitest';
import {
	enableAllowRules,
	jailLocal,
	parseJailList,
	parseJailLocal,
	parseJailStatus,
	parseKeygenLine,
	parseSshdT,
	parseUfwNumbered,
	parseUfwVerbose,
	sshdDropin
} from './security.ts';

describe('security parsers', () => {
	it('parses ufw status numbered with v6 copies and comments', () => {
		const text = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere                   # ssh (atc)
[ 2] 80,443/tcp                 ALLOW IN    Anywhere
[ 3] 5432/tcp                   DENY IN     203.0.113.0/24
[ 4] 22/tcp (v6)                ALLOW IN    Anywhere (v6)              # ssh (atc)
`;
		const rules = parseUfwNumbered(text);
		expect(rules).toHaveLength(4);
		expect(rules[0]).toEqual({
			num: 1,
			to: '22/tcp',
			action: 'ALLOW',
			direction: 'IN',
			from: 'Anywhere',
			v6: false,
			comment: 'ssh (atc)'
		});
		expect(rules[1]).toMatchObject({ num: 2, to: '80,443/tcp', comment: null });
		expect(rules[2]).toMatchObject({ action: 'DENY', from: '203.0.113.0/24' });
		expect(rules[3]).toMatchObject({ num: 4, to: '22/tcp', from: 'Anywhere', v6: true });
		expect(
			parseUfwVerbose(
				'Status: active\nLogging: on (low)\nDefault: deny (incoming), allow (outgoing), disabled (routed)\n'
			)
		).toEqual({ active: true, defaultIncoming: 'deny', defaultOutgoing: 'allow' });
		expect(parseUfwVerbose('Status: inactive\n')).toEqual({
			active: false,
			defaultIncoming: null,
			defaultOutgoing: null
		});
	});

	it('parses sshd -T and writes the drop-in', () => {
		const c = parseSshdT(
			'port 2222\npermitrootlogin without-password\npasswordauthentication no\npubkeyauthentication yes\n'
		);
		expect(c).toEqual({
			port: 2222,
			permitRootLogin: 'prohibit-password',
			passwordAuthentication: false,
			pubkeyAuthentication: true
		});
		expect(
			sshdDropin({ port: 22, permitRootLogin: 'no', passwordAuthentication: false })
		).toContain(
			'Port 22\nPermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no'
		);
	});

	it('parses ssh-keygen -l lines', () => {
		expect(parseKeygenLine('256 SHA256:abcDEF123 ali@mac (ED25519)')).toEqual({
			bits: 256,
			fingerprint: 'SHA256:abcDEF123',
			comment: 'ali@mac',
			type: 'ED25519'
		});
		expect(parseKeygenLine('3072 SHA256:xyz no comment (RSA)')).toMatchObject({
			comment: '',
			type: 'RSA'
		});
		expect(parseKeygenLine('not a key')).toBeNull();
	});

	it('parses fail2ban output and jail.local', () => {
		expect(
			parseJailList('Status\n|- Number of jail:\t2\n`- Jail list:\tsshd, atc-panel\n')
		).toEqual(['sshd', 'atc-panel']);
		const st = parseJailStatus(
			'sshd',
			`Status for the jail: sshd
|- Filter
|  |- Currently failed:\t3
|  |- Total failed:\t42
|  \`- Journal matches:\t_SYSTEMD_UNIT=sshd.service + _COMM=sshd
\`- Actions
   |- Currently banned:\t2
   |- Total banned:\t7
   \`- Banned IP list:\t198.51.100.7 203.0.113.9
`
		);
		expect(st).toEqual({
			name: 'sshd',
			currentlyFailed: 3,
			totalFailed: 42,
			currentlyBanned: 2,
			totalBanned: 7,
			bannedIps: ['198.51.100.7', '203.0.113.9']
		});
		const text = jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h' }, 2222);
		expect(text).toContain('port     = 2222');
		expect(parseJailLocal(text)).toEqual({ maxretry: 5, findtime: '10m', bantime: '1h' });
		expect(parseJailLocal('')).toBeNull();
	});
});

describe('enableAllowRules', () => {
	it('opens SSH and the panel web ports before the firewall goes up', () => {
		expect(enableAllowRules(2222)).toEqual([
			['allow', '2222/tcp', 'comment', 'ssh (atc)'],
			['allow', '80,443/tcp', 'comment', 'web (atc)']
		]);
	});
});
