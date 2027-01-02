// After the restart: everything is back, and the panel over HTTPS without a domain.
import { writeFileSync } from 'node:fs';
import { must, sh, until } from '../kit.mjs';
import { action, hasCookie, job, origin, page, read, shows, visit } from '../panel.mjs';
import {
	PASSWORD,
	SITE_PASSWORD,
	basic,
	node,
	PROJECTS,
	GITEA,
	STATIC,
	answers,
	stackPage,
	notRoots
} from './shared.mjs';

export const restart = {
	'panel after a restart': async () => {
		await until(() => page('/').then((p) => p.username), 'the panel does not answer');
		// pm2 with no app under it is stopped by the agent: it has no start to count then
		for (const unit of ['atc-agent', 'atc-panel', 'pm2-root'])
			must(
				['0', ''].includes(sh(`systemctl show -P NRestarts ${unit}`)),
				`${unit} failed at its first start`
			);
	},
	"programs are root's again": async () => {
		must(notRoots() === '', `the agent's start left with another owner: ${notRoots()}`);
		must(
			sh(
				'/opt/atc-server/runtime/node/bin/node /opt/atc-server/current/scripts/doctor.mjs | grep "Node dosyaları"'
			).startsWith('OK'),
			'doctor does not see it'
		);
	},
	'sites after a restart': async () => {
		await shows('zip-site.test', 'first', '/', 180_000);
		await shows('git-site.test', STATIC.text);
		// Caddy is up before the panel it asks: closed until then, never open
		const none = await visit('locked-site.test');
		must([401, 502].includes(none.status), `without the password: HTTP ${none.status}`);
		await shows('locked-site.test', 'behind the password', '/', 60_000, {
			authorization: basic(SITE_PASSWORD)
		});
		must((await visit('locked-site.test')).status === 401, 'open without its password');
	},
	'apps after a restart': async () => {
		await shows('zip-app.test', 'v1 merhaba true true', '/', 180_000);
		const down = [];
		for (const p of [...PROJECTS, ...GITEA.projects])
			await shows(`${p.id}.test`, p.text).catch(() => down.push(p.id));
		must(down.length === 0, `not answering: ${down.join(', ')}`);
	},
	'databases after a restart': async () => {
		await answers('os-postgres', 'in the backup');
		for (const e of ['mariadb', 'redis', 'valkey']) await answers(`os-${e}`, 'kept');
	},
	'stack after a restart': async () => {
		await until(() => stackPage() === 'kept', 'the stack does not answer');
		await shows('stack-site.test', 'nginx');
	},
	'pm2 moves to the active release': async () => {
		const pid = () => sh('systemctl show -P MainPID pm2-root');
		const before = pid();
		await job((await action('/settings?/updateRenewPm2')).jobId);
		must(pid() !== before, 'pm2 was not restarted');
		must(
			sh('cat /opt/atc-server/pm2-release') === sh('readlink -f /opt/atc-server/current'),
			'pm2 runs from another release'
		);
		await shows('zip-app.test', 'v1 merhaba true true');
		for (const project of PROJECTS) await shows(`${project.id}.test`, project.text);
	},
	// before: a panel without a domain had plain http and nothing else, where its session
	// cookie reaches every port of the address. Caddy's own authority signs for the address
	'HTTPS without a domain': async () => {
		const address = new URL(origin()).hostname;
		const pid = () => sh('systemctl show -P MainPID atc-panel');
		/** The panel restarts a moment after it was told to move: the next question is for the new one. */
		const restarted = async (from) => {
			await until(() => pid() !== from && pid() !== '0', 'the panel did not restart');
			await until(
				async () => (await read('/api/health')).status === 200,
				'the panel does not answer after it moved'
			);
		};
		const move = async (tls) => {
			const from = pid();
			const out = await action('/sites?/panel', { domain: '', tls });
			must(out.changed === true, `nothing moved: ${JSON.stringify(out)}`);
			await restarted(from);
			return out.origin;
		};
		const signIn = async () => {
			await action('/login', { username: 'ostest', password: PASSWORD });
			must((await page('/')).username === 'ostest', 'not signed in');
		};
		const plain = (path) =>
			sh(`curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://${address}${path}`);
		const setup = (flags) =>
			sh(`cd /opt/atc-server/current && ${node} scripts/setup.mjs ${flags} 2>&1`);

		must((await move('1')) === `https://${address}`, 'not at HTTPS under the address');
		must(origin() === `https://${address}`, `the configuration says ${origin()}`);
		// what was opened over plain http does not go on
		must((await read('/api/jobs')).status === 401, 'a session of plain http is still open');
		await signIn();
		must(hasCookie('__Host-atc_session'), 'the session cookie is not bound to the host');
		// the certificate is of Caddy's own authority, whose root the panel hands out
		const root = '/root/os-test-root.crt';
		const cert = await until(async () => {
			const r = await read('/api/caddy/root-cert');
			return r.status === 200 && r.text;
		}, 'no root certificate to download');
		must(cert.startsWith('-----BEGIN CERTIFICATE-----'), 'the download is no certificate');
		writeFileSync(root, cert);
		const secure = () =>
			sh(`curl -fsS --cacert ${root} https://${address}/api/health`).includes('"ok":true');
		await until(secure, 'no HTTPS under the address with a certificate of the own authority');
		// nothing of the panel is left on plain http, and the sites keep theirs
		must(
			plain('/login') === `308 https://${address}/login`,
			`plain http still has a page: ${plain('/login')}`
		);
		await shows('zip-site.test', 'first');
		// its certificate is nothing to renew, to warn about or to delete among those of the domains
		const { certs } = await page('/sites?tab=certificates');
		must(
			!(certs ?? []).some((c) => c.domain === address),
			'the own certificate is among the domains'
		);
		// every update writes the configuration again; it wrote `http://` for the address
		// while the cookies stayed marked for HTTPS, and nobody could sign in after an update
		setup('--install --yes');
		must(origin() === `https://${address}`, `an update wrote ${origin()}`);

		// and back by the panel, as it was installed
		must((await move('0')) === `http://${address}`, 'not back at plain http');
		await signIn();
		// Caddy is loaded a moment after the panel answers again
		await until(() => plain('/login').startsWith('200'), 'the panel is not back on plain http');

		// whoever cannot reach port 443 from outside is locked out of the panel: the way back that
		// the documentation names, from the server itself
		await move('1');
		await until(secure, 'no HTTPS under the address the second time');
		const from = pid();
		setup('--no-ssl --yes');
		await restarted(from);
		must(origin() === `http://${address}`, `the setup left ${origin()}`);
		await signIn();
		await until(() => plain('/login').startsWith('200'), 'the panel is not back on plain http');
		// the panel loads Caddy with the sites again when it starts
		await shows('zip-site.test', 'first');
	}
};
