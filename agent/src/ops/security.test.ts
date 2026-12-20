import { describe, expect, it } from 'vitest';
import {
	jailLocal,
	parseJailList,
	parseJailLocal,
	parseJailStatus,
	parseKeygenLine,
	parseSshdT,
	sshdDropin
} from './security.ts';
import {
	addRuleArgs,
	enableAllowRules,
	parseUfwNumbered,
	numbersToDelete,
	parseUfwVerbose,
	ruleCovers
} from '../os/ufw.ts';

// regression: deleting a rule left its IPv6 copy, so the port stayed open
it('deletes a rule together with its copy for the other address family', () => {
	const rules = parseUfwNumbered(`[ 1] 22/tcp       ALLOW IN    Anywhere
[ 2] 8080/tcp     ALLOW IN    Anywhere      # dev
[ 3] 8080/tcp     ALLOW IN    203.0.113.0/24
[ 4] 22/tcp (v6)  ALLOW IN    Anywhere (v6)
[ 5] 8080/tcp (v6)  ALLOW IN    Anywhere (v6) # dev
`);
	expect(numbersToDelete(rules, 2)).toEqual([5, 2]);
	expect(numbersToDelete(rules, 5)).toEqual([5, 2]);
	expect(numbersToDelete(rules, 3)).toEqual([3]);
	expect(numbersToDelete(rules, 9)).toEqual([]);
});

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
			ports: [2222],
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

	// regression: only the last `port` line counted, so a guard, the firewall and fail2ban missed the
	// others; ListenAddress ports were not seen at all and an unreadable answer read as 22
	it('reads every port sshd listens on and never guesses one', () => {
		const ports = (text: string) => {
			const c = parseSshdT(text);
			return [c.port, c.ports];
		};
		expect(
			ports(
				'port 22\nport 2222\nlistenaddress [::]:22\nlistenaddress 0.0.0.0:22\nlistenaddress [::]:2222\nlistenaddress 0.0.0.0:2222\n'
			)
		).toEqual([22, [22, 2222]]);
		expect(ports('port 22\nlistenaddress 0.0.0.0:2022\nlistenaddress [::]:2022\n')).toEqual([
			2022,
			[2022]
		]);
		expect(() => parseSshdT('permitrootlogin no\n')).toThrow('names no port');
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
		const text = jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h', ignoreip: [] }, [2222]);
		expect(text).toContain('port     = 2222');
		expect(text).not.toContain('ignoreip');
		expect(parseJailLocal(text)).toEqual({
			maxretry: 5,
			findtime: '10m',
			bantime: '1h',
			ignoreip: []
		});
		// the never-banned list keeps fail2ban's loopback default and reads back without it
		const kept = {
			maxretry: 5,
			findtime: '10m',
			bantime: '1h',
			ignoreip: ['2.57.121.112', '10.0.0.0/24']
		};
		const withList = jailLocal(kept, [22, 2222]);
		expect(withList).toContain('ignoreip = 127.0.0.1/8 ::1 2.57.121.112 10.0.0.0/24');
		expect(parseJailLocal(withList)).toEqual(kept);
		expect(parseJailLocal('')).toBeNull();
	});
});

describe('enableAllowRules', () => {
	const rule = (to: string, num = 1) => ({
		num,
		to,
		action: 'ALLOW' as const,
		direction: 'IN' as const,
		from: 'Anywhere',
		v6: false,
		comment: null
	});
	it('opens SSH and the panel web ports before the firewall goes up', () => {
		expect(enableAllowRules([2222])).toEqual([
			['allow', '2222/tcp', 'comment', 'ssh (atc)'],
			['allow', '80,443/tcp', 'comment', 'web (atc)']
		]);
	});
	it('opens every SSH port', () => {
		expect(enableAllowRules([22, 2222], [rule('22/tcp'), rule('80,443/tcp', 2)])).toEqual([
			['allow', '2222/tcp', 'comment', 'ssh (atc)']
		]);
	});
	it('skips ports an existing rule already allows, so re-enabling adds no duplicates', () => {
		expect(enableAllowRules([22], [rule('22/tcp'), rule('80,443/tcp', 2)])).toEqual([]);
		expect(enableAllowRules([22], [rule('22/tcp'), rule('80/tcp', 2)])).toEqual([
			['allow', '443/tcp', 'comment', 'web (atc)']
		]);
		expect(enableAllowRules([22], [rule('8000:9000/tcp')])).toEqual([
			['allow', '22/tcp', 'comment', 'ssh (atc)'],
			['allow', '80,443/tcp', 'comment', 'web (atc)']
		]);
	});
	it('matches single ports, lists and ranges', () => {
		expect(ruleCovers('80,443/tcp', 443)).toBe(true);
		expect(ruleCovers('8000:8100/tcp', 8050)).toBe(true);
		expect(ruleCovers('22/tcp (v6)', 22)).toBe(true);
		expect(ruleCovers('Anywhere', 1)).toBe(true);
		expect(ruleCovers('80/tcp', 443)).toBe(false);
	});
});

describe('addRuleArgs', () => {
	it('uses the grammar ufw accepts with and without a source address', () => {
		const rule = { action: 'allow', port: '8080', proto: 'tcp', comment: 'my app' } as const;
		expect(addRuleArgs(rule)).toEqual(['allow', '8080/tcp', 'comment', 'my app']);
		expect(addRuleArgs({ ...rule, proto: 'any', comment: undefined })).toEqual(['allow', '8080']);
		expect(addRuleArgs({ ...rule, from: '10.0.0.0/8', comment: undefined }).join(' ')).toBe(
			'allow from 10.0.0.0/8 to any port 8080 proto tcp'
		);
	});
});
