import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	adminNames,
	ignoredSettings,
	parseKeygenLine,
	parseSshdT,
	passwordUsable,
	settingLine,
	sshdDropin
} from '../sshd-settings.ts';
import {
	jailLocal,
	notAnswering,
	syncJailPorts,
	parseJailList,
	parseJailLocal,
	parseJailStatus
} from './fail2ban.ts';
import { keepSomebodyIn, readKey } from './ssh.ts';
import {
	addRuleArgs,
	enableAllowRules,
	parseUfwNumbered,
	numbersToDelete,
	parseProfiles,
	parseUfwAdded,
	parseUfwVerbose,
	sshDenial,
	withProfilePorts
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

	// regression: the key was handed over as /dev/stdin, which a child of Node cannot open: every key
	// was refused and no existing one was listed
	it.skipIf(!existsSync('/usr/bin/ssh-keygen'))('reads a real public key', async () => {
		const key =
			'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINFvDxQElXGljZBHU02wNePKcznvjA8iZl+j1yzCH8Tw me@laptop';
		expect(await readKey(key)).toEqual({
			bits: 256,
			fingerprint: 'SHA256:MJL8HhBSDhYT0aDFAuru47R1Piw4iQJbEb+6G8nKmBc',
			comment: 'me@laptop',
			type: 'ED25519'
		});
		expect(await readKey('not a key')).toBeNull();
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
	// regression: off and on again put a rule for everyone beside SSH for one address
	it('opens nothing that is let in for some addresses only', () => {
		const web = rule('80,443/tcp', 2);
		expect(enableAllowRules([22], [{ ...rule('22/tcp'), from: '203.0.113.4' }, web])).toEqual([]);
		// the VPN's own rule is no way in once the VPN goes
		expect(enableAllowRules([22], [rule('22/tcp on wg0'), web])).toHaveLength(1);
		expect(enableAllowRules([22], [{ ...rule('OpenSSH'), ports: '22/tcp' }, web])).toEqual([]);
	});
});

describe('the rules ufw holds while it is off', () => {
	const added = `Added user rules (see 'ufw status' for running firewall):
ufw allow in on wg0 from 10.88.0.2 to any port 22 proto tcp comment 'atc-vpn'
ufw deny 22/tcp comment 'atc-vpn'
ufw allow from 203.0.113.0/24 to any port 22 proto tcp comment 'the office'
ufw limit OpenSSH
ufw allow 80,443/tcp comment 'web (atc)'
ufw deny out 25/tcp
ufw route allow in on eth0 out on docker0
ufw allow from 2001:db8::/64 to any port 53
`;
	it('reads them in the form of the numbered list', () => {
		expect(
			parseUfwAdded(added).map((r) => [r.to, r.action, r.direction, r.from, r.comment])
		).toEqual([
			['22/tcp on wg0', 'ALLOW', 'IN', '10.88.0.2', 'atc-vpn'],
			['22/tcp', 'DENY', 'IN', 'Anywhere', 'atc-vpn'],
			['22/tcp', 'ALLOW', 'IN', '203.0.113.0/24', 'the office'],
			['OpenSSH', 'LIMIT', 'IN', 'Anywhere', null],
			['80,443/tcp', 'ALLOW', 'IN', 'Anywhere', 'web (atc)'],
			['25/tcp', 'DENY', 'OUT', 'Anywhere', null],
			['53', 'ALLOW', 'IN', '2001:db8::/64', null]
		]);
		expect(parseUfwAdded('Added user rules (see …):\n(None)\n')).toEqual([]);
	});

	it('knows the ports behind an application profile', () => {
		const profiles = parseProfiles(
			'[OpenSSH]\ntitle=x\nports=22/tcp\n\n[Nginx Full]\nports=80,443/tcp\n'
		);
		const [, , , ssh] = withProfilePorts(parseUfwAdded(added), profiles);
		expect(ssh!.ports).toBe('22/tcp');
	});

	it("names the hand-made rule that would shut SSH, never the VPN's own", () => {
		const deny = parseUfwAdded('ufw deny 22/tcp');
		expect(sshDenial(deny, [22], ['atc-vpn'])).toBe('ufw delete deny 22/tcp');
		expect(
			sshDenial(parseUfwAdded("ufw deny 22/tcp comment 'atc-vpn'"), [22], ['atc-vpn'])
		).toBeNull();
		expect(sshDenial(parseUfwAdded('ufw allow 22/tcp\nufw deny 22/tcp'), [22], [])).toBeNull();
		expect(sshDenial(deny, [22, 2222], [])).toBeNull();
	});
});

describe('who administers the server', () => {
	const passwd = `root:x:0:0:root:/root:/bin/bash
ops:x:1000:1000::/home/ops:/bin/bash
main:x:1001:27::/home/main:/bin/zsh
bot:x:1002:1002::/home/bot:/usr/sbin/nologin
`;
	it('takes members and main groups, not accounts without a shell', () => {
		expect(adminNames('sudo:x:27:ops,bot,gone\nops:x:1000:\n', passwd).sort()).toEqual([
			'main',
			'ops',
			'root'
		]);
	});
	it('tells a usable password from a locked one', () => {
		const shadow = 'root:*:1:::::\nops:$y$j9T$abc$def:1:::::\nbot:!$6$x$y:1:::::\nempty::1:::::\n';
		const of = (u: string) => passwordUsable(shadow, u);
		expect([of('root'), of('ops'), of('bot'), of('empty'), of('gone')]).toEqual([
			false,
			true,
			false,
			false,
			false
		]);
	});
});

describe('settings sshd does not take', () => {
	const got = parseSshdT(
		'port 2222\nport 22\nlistenaddress 0.0.0.0:2222\nlistenaddress 0.0.0.0:22\npermitrootlogin without-password\npasswordauthentication yes\npubkeyauthentication yes\n'
	);
	it('names the ones another file decides', () => {
		const want = { port: 22, permitRootLogin: 'prohibit-password', passwordAuthentication: true };
		expect(ignoredSettings(want, got)).toEqual([]);
		expect(ignoredSettings({ ...want, passwordAuthentication: false }, got)).toEqual([
			'passwordauthentication'
		]);
		expect(ignoredSettings({ ...want, port: 2200, permitRootLogin: 'no' }, got)).toEqual([
			'port',
			'permitrootlogin'
		]);
	});
	it('finds the line, comments and Match blocks aside', () => {
		const text = '# PermitRootLogin yes\n  PermitRootLogin no\nMatch User x\nPort 5\n';
		expect(settingLine(text, 'permitrootlogin')).toBe('PermitRootLogin no');
		expect(settingLine(text, 'port')).toBeNull();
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
	// regression: it was added after the rule that lets everyone in, and ufw takes the first that fits
	it('puts a rule that refuses one address before all others', () => {
		const rule = { action: 'deny', port: '22', proto: 'tcp', from: '203.0.113.7' } as const;
		expect(addRuleArgs(rule).join(' ')).toBe(
			'prepend deny from 203.0.113.7 to any port 22 proto tcp'
		);
		expect(addRuleArgs({ ...rule, action: 'limit' })[0]).toBe('prepend');
		expect(addRuleArgs({ ...rule, from: undefined })).toEqual(['deny', '22/tcp']);
	});
});

// regression: the jail file was written before fail2ban was told; when that failed, every
// later look found the file "already right" and the service guarded the old port for good
describe('the SSH jail after the port moved', () => {
	const jail = (port: number) =>
		jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h', ignoreip: [] }, [port]);
	const server = (text: string, reload: () => Promise<void>) => {
		const s = {
			text,
			reloads: 0,
			read: () => Promise.resolve(s.text),
			write: (t: string) => {
				s.text = t;
				return Promise.resolve();
			},
			ports: () => Promise.resolve([2222]),
			reload: () => {
				s.reloads++;
				return reload();
			}
		};
		return s;
	};

	it('follows the port, and has nothing to do the second time', async () => {
		const s = server(jail(22), () => Promise.resolve());
		expect(await syncJailPorts(s)).toBe(true);
		expect(s.text).toBe(jail(2222));
		expect(await syncJailPorts(s)).toBe(false);
		expect(s.reloads).toBe(1);
	});

	it('says so when fail2ban did not take it, and tries again at the next look', async () => {
		let broken = true;
		const s = server(jail(22), () =>
			broken ? Promise.reject(new Error('fail2ban does not answer')) : Promise.resolve()
		);
		await expect(syncJailPorts(s)).rejects.toThrow('fail2ban does not answer');
		// as it was: the difference is what makes the next look try
		expect(s.text).toBe(jail(22));
		broken = false;
		expect(await syncJailPorts(s)).toBe(true);
		expect(s.reloads).toBe(2);
	});

	it('leaves a file the panel did not write alone', async () => {
		const s = server('[sshd]\nenabled = true\n', () => Promise.resolve());
		expect(await syncJailPorts(s)).toBe(false);
		expect(s.reloads).toBe(0);
	});
});

// regression: an install or a new configuration said "done" over a fail2ban that never
// came up
it('says after what fail2ban went silent, with the last line of its journal', () => {
	expect(
		notAnswering(
			'the install',
			'ERROR Failed during configuration: Have not found any log file for sshd jail'
		)
	).toBe(
		'fail2ban does not answer after the install: ERROR Failed during configuration: Have not found any log file for sshd jail'
	);
	expect(notAnswering('it was switched on', '')).toBe(
		'fail2ban does not answer after it was switched on'
	);
});

// regression: settings that could not be read counted as "this server has no sshd", and the
// last administrator could be removed without the check ever running
describe('the check that somebody can still sign in', () => {
	const access = {
		permitRootLogin: 'no',
		passwordAuthentication: true,
		pubkeyAuthentication: true,
		admins: [{ name: 'ops', key: true, password: true }],
		rootHasKey: false
	} as never;
	const unread = () => Promise.reject(new Error('sshd -T exited with 255'));

	it('refuses the change that shuts out the last one', async () => {
		const os = { config: () => Promise.resolve(access), hasSshd: () => Promise.resolve(true) };
		await expect(keepSomebodyIn({ removeAdmin: 'ops' }, os)).rejects.toMatchObject({
			detail: { reason: 'ssh_lockout' }
		});
	});

	it('refuses every change while a server with sshd does not say its settings', async () => {
		const os = { config: unread, hasSshd: () => Promise.resolve(true) };
		await expect(keepSomebodyIn({ removeAdmin: 'ops' }, os)).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { reason: 'ssh_unread', command: 'sshd -T' }
		});
	});

	it('has nothing to check on a server without sshd', async () => {
		const os = { config: unread, hasSshd: () => Promise.resolve(false) };
		await expect(keepSomebodyIn({ removeAdmin: 'ops' }, os)).resolves.toBeUndefined();
	});
});
