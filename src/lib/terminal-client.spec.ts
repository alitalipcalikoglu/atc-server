import { describe, expect, it } from 'vitest';
import {
	TerminalClient,
	fromBase64,
	terminalSocketUrl,
	toBase64
} from './terminal-client.svelte.js';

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

// A minimal WebSocket double: records instances, lets the test fire their events.
class FakeSocket {
	static instances: FakeSocket[] = [];
	static OPEN = 1;
	readyState = 1;
	closed: [number, string][] = [];
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((ev: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(public url: string) {
		FakeSocket.instances.push(this);
	}
	send(s: string) {
		this.sent.push(s);
	}
	close(code: number, reason: string) {
		this.closed.push([code, reason]);
		this.readyState = 3;
	}
}

describe('TerminalClient', () => {
	// audit 2026-12-26: the page printed the word "websocket" for a connection that never opened
	it('has no message of its own for a connection that fails, and outlives a frame it cannot read', () => {
		const g = globalThis as unknown as { WebSocket: unknown; window: unknown };
		const saved = { WebSocket: g.WebSocket, window: g.window };
		g.WebSocket = FakeSocket;
		g.window = { location: { protocol: 'http:', host: 'panel.test' } };
		try {
			FakeSocket.instances = [];
			const client = new TerminalClient();
			client.connect({ cols: 80, rows: 24 });
			const [ws] = FakeSocket.instances;
			expect(() => ws.onmessage?.({ data: '<html>' })).not.toThrow();
			expect(client.status).toBe('connecting');
			ws.onerror?.();
			expect(client).toMatchObject({ status: 'error', error: null });
		} finally {
			Object.assign(g, saved);
		}
	});

	it('ignores the late close of a replaced socket, so the next new session still detaches the old one', () => {
		const g = globalThis as unknown as { WebSocket: unknown; window: unknown };
		const saved = { WebSocket: g.WebSocket, window: g.window };
		g.WebSocket = FakeSocket;
		g.window = { location: { protocol: 'http:', host: 'panel.test' } };
		try {
			FakeSocket.instances = [];
			const client = new TerminalClient();
			client.connect({ cols: 80, rows: 24 });
			const [first] = FakeSocket.instances;
			first.onmessage?.({ data: JSON.stringify({ t: 'opened', id: 'a' }) });
			expect(client.status).toBe('open');

			// "new session": the first socket is told to leave and a second one opens
			client.connect({ cols: 80, rows: 24 });
			const second = FakeSocket.instances[1];
			expect(first.closed).toEqual([[1000, 'leave']]);
			second.onmessage?.({ data: JSON.stringify({ t: 'opened', id: 'b' }) });
			expect(client.status).toBe('open');

			// the browser reports the first socket's close only now
			first.onclose?.();
			expect(client.status).toBe('open');
			expect(client.sessionId).toBe('b');

			// a third "new session" must still close the second socket (it was lost before the fix)
			client.connect({ cols: 80, rows: 24 });
			expect(second.closed).toEqual([[1000, 'leave']]);
			expect(FakeSocket.instances).toHaveLength(3);
		} finally {
			g.WebSocket = saved.WebSocket;
			g.window = saved.window;
		}
	});

	// regression (flaky E2E): the newest shell ended between the page's list and the attach, and
	// entering the terminal showed an empty screen instead of a shell
	it('says that the shell goes on elsewhere, and does not take it for ended or closed', () => {
		const g = globalThis as unknown as { WebSocket: unknown; window: unknown };
		const saved = { WebSocket: g.WebSocket, window: g.window };
		g.WebSocket = FakeSocket;
		g.window = { location: { protocol: 'http:', host: 'panel.test' } };
		try {
			FakeSocket.instances = [];
			const client = new TerminalClient();
			client.connect({ cols: 80, rows: 24 }, 'shared');
			const [ws] = FakeSocket.instances;
			ws.onmessage?.({ data: JSON.stringify({ t: 'opened', id: 'shared' }) });
			expect(client.status).toBe('open');
			ws.onmessage?.({ data: JSON.stringify({ t: 'moved' }) });
			ws.onclose?.();
			expect(client.status).toBe('moved');
			expect(client.active).toBe(false);
			expect(client.sessionId).toBeNull();
			// nothing is opened or resumed by itself: the two tabs would take it from each other
			expect(FakeSocket.instances).toHaveLength(1);
		} finally {
			g.WebSocket = saved.WebSocket;
			g.window = saved.window;
		}
	});

	it('opens a new shell when the one resumed on entry has ended meanwhile', () => {
		const g = globalThis as unknown as { WebSocket: unknown; window: unknown };
		const saved = { WebSocket: g.WebSocket, window: g.window };
		g.WebSocket = FakeSocket;
		g.window = { location: { protocol: 'http:', host: 'panel.test' } };
		try {
			FakeSocket.instances = [];
			const client = new TerminalClient();
			client.pane = {
				size: () => ({ cols: 80, rows: 24 }),
				reset: () => undefined,
				focus: () => undefined,
				write: () => undefined
			};
			client.start({ user: 'deploy' }, 'old', true);
			const [resumed] = FakeSocket.instances;
			expect(resumed.url).toContain('?session=old');
			resumed.onmessage?.({ data: JSON.stringify({ t: 'gone' }) });
			const fresh = FakeSocket.instances[1];
			expect(fresh.url).not.toContain('session=');
			fresh.onopen?.();
			expect(JSON.parse(fresh.sent[0])).toMatchObject({ t: 'open', user: 'deploy' });
			expect(client.status).toBe('connecting');

			// a shell picked from the list that is gone says so: nothing opens behind the user's back
			client.start({}, 'listed');
			FakeSocket.instances.at(-1)!.onmessage?.({ data: JSON.stringify({ t: 'gone' }) });
			expect(client.status).toBe('gone');
			expect(FakeSocket.instances).toHaveLength(3);
		} finally {
			g.WebSocket = saved.WebSocket;
			g.window = saved.window;
		}
	});
});
