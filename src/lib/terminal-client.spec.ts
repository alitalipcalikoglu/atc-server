import { describe, expect, it } from 'vitest';
import { fromBase64, terminalSocketUrl, toBase64 } from './terminal-client.svelte.js';

describe('terminal client helpers', () => {
	it('round-trips utf-8 through base64', () => {
		const text = 'ls -la ~/çalışma\r';
		expect(new TextDecoder().decode(fromBase64(toBase64(text)))).toBe(text);
	});
	it('derives the socket url from the page location', () => {
		expect(terminalSocketUrl({ protocol: 'https:', host: 'panel.test' })).toBe(
			'wss://panel.test/ws/terminal'
		);
		expect(terminalSocketUrl({ protocol: 'http:', host: '10.0.0.5:3900' })).toBe(
			'ws://10.0.0.5:3900/ws/terminal'
		);
	});
});
