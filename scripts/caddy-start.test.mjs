import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsStartConfig, panelOnlyConfig, panelOrigin } from './lib/caddy-start.mjs';

const answers = { port: 3900, domain: '', ssl: false };
const env = { PORT: '3900', DOMAIN: '', SESSION_SECURE: 'false' };
const text = JSON.stringify(panelOnlyConfig(answers));

test('an update keeps the configuration with the hosted sites', () => {
	// regression: every install wrote the panel-only file, so all sites answered with the login page
	assert.equal(needsStartConfig(text, answers, env), false);
});

test('a first install, a broken file or another address writes the start configuration', () => {
	assert.equal(needsStartConfig(null, answers, {}), true);
	assert.equal(needsStartConfig('{', answers, env), true);
	assert.equal(needsStartConfig('{}', answers, env), true);
	assert.equal(needsStartConfig(text, { ...answers, port: 3901 }, env), true);
	assert.equal(needsStartConfig(text, { ...answers, domain: 'panel.test' }, env), true);
	assert.equal(needsStartConfig(text, { ...answers, ssl: true }, env), true);
});

// review: every update writes the configuration again. A panel moved to HTTPS without a domain got
// `http://` back as its address while its cookies stayed marked for HTTPS: nobody could sign in
test('an update keeps the address of a panel on HTTPS without a domain', () => {
	const primary = '10.0.0.5';
	const own = (saved) => panelOrigin({ domain: '', ssl: true, saved, primary });
	// the address the panel moved to: behind a cloud NAT no network card names it
	assert.equal(own('https://203.0.113.7'), 'https://203.0.113.7');
	assert.equal(own('https://[2001:db8::7]'), 'https://[2001:db8::7]');
	// it is turned on here for the first time, or what is saved is no address
	assert.equal(own('http://203.0.113.7'), 'https://203.0.113.7');
	assert.equal(own(undefined), 'https://10.0.0.5');
	assert.equal(own('https://panel.example.com'), 'https://10.0.0.5');
	assert.equal(own('not an address'), 'https://10.0.0.5');
	// plain http and a domain as ever
	assert.equal(
		panelOrigin({ domain: '', ssl: false, saved: 'https://203.0.113.7', primary }),
		'http://10.0.0.5'
	);
	assert.equal(
		panelOrigin({ domain: 'panel.example.com', ssl: true, saved: 'http://10.0.0.5', primary }),
		'https://panel.example.com'
	);
	assert.equal(
		panelOrigin({ domain: 'panel.example.com', ssl: false, primary }),
		'http://panel.example.com'
	);
	// and the configuration with the sites stays as it is
	const answers = { port: 3900, domain: '', ssl: true };
	const text = JSON.stringify(panelOnlyConfig(answers));
	assert.equal(
		needsStartConfig(text, answers, { PORT: '3900', DOMAIN: '', SESSION_SECURE: 'true' }),
		false
	);
});

// review 2026-12-24: a new installation with HTTPS and no domain answered on plain http alone until
// the first account existed, and the form that makes that account is refused over plain http
test('HTTPS without a domain is there from the first start: own authority, plain http sent on', () => {
	const c = panelOnlyConfig({ port: 3900, domain: '', ssl: true, address: '[2001:db8::7]' });
	const server = c.apps.http.servers.atc;
	assert.deepEqual(server.listen, [':80', ':443']);
	assert.deepEqual(server.tls_connection_policies, [{ default_sni: '2001:db8::7' }]);
	assert.deepEqual(server.routes[0].match, [{ protocol: 'http' }]);
	assert.equal(server.routes[0].handle[0].status_code, 308);
	assert.equal(server.routes[1].handle[0].upstreams[0].dial, '127.0.0.1:3900');
	assert.deepEqual(c.apps.tls, {
		certificates: { automate: ['2001:db8::7'] },
		automation: { policies: [{ subjects: ['2001:db8::7'], issuers: [{ module: 'internal' }] }] }
	});
	// plain http and a domain stay as they were
	assert.deepEqual(
		panelOnlyConfig({ port: 3900, domain: '', ssl: false, address: '10.0.0.5' }).apps,
		{
			http: { servers: { atc: { listen: [':80'], routes: [server.routes[1]] } } }
		}
	);
	assert.equal(
		panelOnlyConfig({ port: 3900, domain: 'p.example.com', ssl: true, address: null }).apps.tls,
		undefined
	);
});
