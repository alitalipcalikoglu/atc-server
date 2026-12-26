import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { putFile, uploadProblem } from './upload.js';

type Hook = (() => void) | null;
class FakeXhr {
	static last: FakeXhr;
	status = 0;
	responseText = '';
	upload = { onprogress: null };
	onload: Hook = null;
	onerror: Hook = null;
	onabort: Hook = null;
	ontimeout: Hook = null;
	constructor() {
		FakeXhr.last = this;
	}
	open(): void {}
	send(): void {}
	abort(): void {
		this.onabort?.();
	}
}

describe('putFile', () => {
	const g = globalThis as unknown as { XMLHttpRequest: unknown };
	const saved = g.XMLHttpRequest;
	beforeEach(() => {
		g.XMLHttpRequest = FakeXhr;
	});
	afterEach(() => {
		g.XMLHttpRequest = saved;
	});

	// audit 2026-12-26: a connection that broke read "Yükleme başarısız: 0", a session that ended "401"
	it('says why an upload failed in words', async () => {
		const lost = putFile('/x', new Blob(['a']));
		FakeXhr.last.onerror?.();
		expect(uploadProblem(await lost)).toBe(m.upload_connection_lost());
		const out = putFile('/x', new Blob(['a']));
		Object.assign(FakeXhr.last, { status: 401, responseText: '{"error":"unauthorized"}' });
		FakeXhr.last.onload?.();
		expect(uploadProblem(await out)).toBe(m.upload_signed_out());
		expect(uploadProblem({ status: 413, message: 'too large', body: null })).toBe('too large');
	});

	it('ends when its window is closed', async () => {
		const stop = new AbortController();
		const reply = putFile('/x', new Blob(['a']), undefined, stop.signal);
		stop.abort();
		expect((await reply).status).toBe(0);
	});
});
