// What a mail program and a receiving server do, as far as the test of the mail server needs it:
// SMTP and IMAP by hand, and the check of a DKIM signature (RFC 6376, relaxed/relaxed).
import { createHash, createPrivateKey, createPublicKey, createVerify } from 'node:crypto';
import { connect as tcp, type Socket } from 'node:net';
import { connect as tls, type TLSSocket } from 'node:tls';

const HOST = '127.0.0.1';
const WAIT_MS = 60_000;

/** A connection read up to what `done` recognizes. */
class Talk {
	private text = '';
	private wake: () => void = () => undefined;
	private failed: Error | null = null;
	socket: Socket;
	constructor(socket: Socket) {
		this.socket = socket;
		this.listen();
	}
	private listen(): void {
		this.socket.on('data', (d: Buffer) => {
			this.text += d.toString('latin1');
			this.wake();
		});
		this.socket.on('error', (e) => {
			this.failed = e;
			this.wake();
		});
		this.socket.on('close', () => {
			this.failed ??= new Error(`closed after: ${this.text.slice(-300)}`);
			this.wake();
		});
	}
	async until(done: RegExp): Promise<string> {
		const end = Date.now() + WAIT_MS;
		for (;;) {
			const m = done.exec(this.text);
			if (m) {
				const upTo = m.index + m[0].length;
				const got = this.text.slice(0, upTo);
				this.text = this.text.slice(upTo);
				return got;
			}
			if (this.failed) throw this.failed;
			if (Date.now() > end) throw new Error(`no answer: ${this.text.slice(-300)}`);
			await new Promise<void>((r) => {
				this.wake = r;
				setTimeout(r, 1000).unref();
			});
		}
	}
	secure(): void {
		this.socket.removeAllListeners();
		this.socket = tls({ socket: this.socket, rejectUnauthorized: false });
		this.listen();
	}
}

const REPLY = /^(?:\d{3}-.*\r\n)*\d{3} .*\r\n/;
const base64 = (s: string) => Buffer.from(s).toString('base64');

export type Sent = { code: number; text: string };
/** Sends one mail and returns the last answer: 250 when it was taken, else what refused it. */
export async function send(o: {
	/** 465 is encrypted from its first byte, 587 after a word, any other as a foreign server's. */
	port: number;
	/** The name it says it has. */
	name?: string;
	login?: { user: string; password: string };
	from: string;
	to: string;
	mail: string;
}): Promise<Sent> {
	const hello = `EHLO ${o.name ?? 'client.test'}`;
	const talk = new Talk(
		o.port === 465
			? tls({ host: HOST, port: o.port, rejectUnauthorized: false })
			: tcp({ host: HOST, port: o.port })
	);
	const ask = async (line?: string): Promise<Sent> => {
		if (line !== undefined) talk.socket.write(`${line}\r\n`);
		const text = await talk.until(REPLY);
		return { code: Number(/(\d{3}) [^\r]*\r\n$/.exec(text)![1]), text };
	};
	try {
		await ask();
		await ask(hello);
		if (o.port === 587) {
			await ask('STARTTLS');
			talk.secure();
			await ask(hello);
		}
		const steps = [
			...(o.login ? [`AUTH PLAIN ${base64(`\0${o.login.user}\0${o.login.password}`)}`] : []),
			`MAIL FROM:<${o.from}>`,
			`RCPT TO:<${o.to}>`,
			'DATA'
		];
		for (const step of steps) {
			const r = await ask(step);
			if (r.code >= 400) return r;
		}
		return await ask(`${o.mail.replaceAll('\r\n.', '\r\n..')}\r\n.`);
	} finally {
		talk.socket.destroy();
	}
}

export const mail = (from: string, to: string, subject: string, text = 'Hello.'): string =>
	[
		`From: <${from}>`,
		`To: <${to}>`,
		`Subject: ${subject}`,
		`Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
		`Message-ID: <${createHash('sha1').update(subject).digest('hex')}@client.test>`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'',
		text
	].join('\r\n');

/** The subjects of all mail in the inbox of a mailbox; throws when the sign-in is refused. */
export async function inbox(user: string, password: string): Promise<string[]> {
	const talk = new Talk(tls({ host: HOST, port: 993, rejectUnauthorized: false }));
	let n = 0;
	const ask = async (line: string): Promise<string> => {
		const tag = `a${++n}`;
		talk.socket.write(`${tag} ${line}\r\n`);
		const text = await talk.until(new RegExp(`^${tag} .*\\r\\n`, 'm'));
		if (!new RegExp(`^${tag} OK`, 'm').test(text)) throw new Error(text);
		return text;
	};
	try {
		await talk.until(/^\* OK .*\r\n/);
		await ask(`LOGIN "${user}" "${password}"`);
		const selected = await ask('SELECT INBOX');
		if (/^\* 0 EXISTS/m.test(selected)) return [];
		const text = await ask('FETCH 1:* (BODY.PEEK[HEADER.FIELDS (SUBJECT)])');
		return [...text.matchAll(/^Subject: (.*)\r$/gm)].map((m) => m[1]);
	} finally {
		talk.socket.destroy();
	}
}

/** The fingerprint of the certificate the mail programs are shown. */
export const shownCert = (): Promise<string> =>
	new Promise((resolve, reject) => {
		const socket: TLSSocket = tls(
			{ host: HOST, port: 993, servername: 'mail.test', rejectUnauthorized: false },
			() => {
				resolve(socket.getPeerCertificate().fingerprint256);
				socket.destroy();
			}
		);
		socket.once('error', reject);
	});

const squeeze = (s: string) => s.replace(/\r\n(?=[ \t])/g, '').replace(/[ \t]+/g, ' ');
const relaxHeader = (h: string): string => {
	const i = h.indexOf(':');
	return `${h.slice(0, i).trim().toLowerCase()}:${squeeze(h.slice(i + 1)).trim()}`;
};
const relaxBody = (b: string): string => {
	const lines = b.split('\r\n').map((l) => l.replace(/[ \t]+/g, ' ').trimEnd());
	while (lines.at(-1) === '') lines.pop();
	return lines.length ? `${lines.join('\r\n')}\r\n` : '';
};

/** What the first signature of a mail says, and whether it holds for this key. */
export function checkDkim(raw: string, privateKey: string) {
	const text = raw.replace(/\r?\n/g, '\r\n');
	const cut = text.indexOf('\r\n\r\n');
	const headers = text.slice(0, cut).split(/\r\n(?![ \t])/);
	const body = text.slice(cut + 4);
	const signature = headers.find((h) => /^dkim-signature:/i.test(h));
	if (!signature) return null;
	const tags = new Map(
		squeeze(signature.slice(signature.indexOf(':') + 1))
			.split(';')
			.map((t) => t.trim())
			.filter(Boolean)
			.map((t) => [t.slice(0, t.indexOf('=')).trim(), t.slice(t.indexOf('=') + 1).trim()])
	);
	const left = [...headers];
	const signed = (tags.get('h') ?? '').split(':').flatMap((name) => {
		const i = left.findLastIndex(
			(h) => h.slice(0, h.indexOf(':')).trim().toLowerCase() === name.trim().toLowerCase()
		);
		return i < 0 ? [] : left.splice(i, 1);
	});
	const own = relaxHeader(signature).replace(/(;\s?b=)[^;]*/, '$1');
	const verify = createVerify('RSA-SHA256').update([...signed.map(relaxHeader), own].join('\r\n'));
	const key = createPublicKey(createPrivateKey(privateKey));
	const strip = (v = '') => v.replaceAll(' ', '');
	return {
		domain: tags.get('d'),
		selector: tags.get('s'),
		bodyHolds:
			createHash('sha256').update(relaxBody(body)).digest('base64') === strip(tags.get('bh')),
		holds: verify.verify(key, strip(tags.get('b')), 'base64')
	};
}
