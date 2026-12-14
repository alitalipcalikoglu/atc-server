// Prints the health of an installation; exit 1 when something is wrong. Safe to run as any user.
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { APP_DIR, CONF_DIR, readEnv } from './lib/env.mjs';

const panelEnv = readEnv('panel');
const agentEnv = readEnv('agent');
const socket = agentEnv.AGENT_SOCKET ?? panelEnv.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const port = panelEnv.PORT ?? '3900';
let bad = 0;
const ok = (label, good, detail = '') => {
	console.log(`${good ? 'OK  ' : 'FAIL'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!good) bad++;
};
const unitActive = (u) => {
	try {
		return execFileSync('systemctl', ['is-active', u], { encoding: 'utf8' }).trim() === 'active';
	} catch {
		return false;
	}
};

ok('node runtime', process.version.startsWith('v26'), process.version);
ok(
	`config dir ${CONF_DIR}`,
	existsSync(`${CONF_DIR}/panel.env`) && existsSync(`${CONF_DIR}/agent.env`)
);
ok(
	`app dir ${APP_DIR}`,
	existsSync(`${APP_DIR}/current/build/index.js`) &&
		existsSync(`${APP_DIR}/current/build-agent/agent.mjs`)
);
ok('atc-agent.service active', unitActive('atc-agent'));
ok('atc-panel.service active', unitActive('atc-panel'));
ok(`agent socket ${socket}`, existsSync(socket) && statSync(socket).isSocket());
try {
	const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
		signal: AbortSignal.timeout(3000)
	});
	const body = await res.json();
	ok(`panel health :${port}`, res.ok && body.ok === true, JSON.stringify(body));
} catch (e) {
	ok(`panel health :${port}`, false, e.message);
}
process.exit(bad ? 1 : 0);
