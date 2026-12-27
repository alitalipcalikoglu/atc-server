import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settleWait } from './lib/settle.mjs';

// regression: the idle budget measured the agent's first minute right after an install, and failed
test('waits until the youngest service is a minute old, and not at all past that', () => {
	assert.equal(settleWait([5, 300]), 55);
	assert.equal(settleWait([59.2, 61]), 1);
	assert.equal(settleWait([60, 4000]), 0);
	assert.equal(settleWait([]), 0);
	assert.equal(settleWait([10], 30), 20);
});
