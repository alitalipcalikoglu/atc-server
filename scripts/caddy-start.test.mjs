import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsStartConfig, panelOnlyConfig } from './lib/caddy-start.mjs';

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
