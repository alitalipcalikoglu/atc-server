// Reads one DMARC report (RFC 7489, appendix C) out of the mail it came in. The mail is a stranger's:
// everything is bounded, nothing in it is believed further than its form, and what is not a report
// about the expected domain is no report.
import { isIP } from 'node:net';
import { gunzipSync, inflateRawSync } from 'node:zlib';

/** One sender of a domain as a receiver saw it. */
export type DmarcRow = { ip: string; count: number; pass: boolean };
export type DmarcReport = {
	domain: string;
	/** Who wrote it: the receiver. */
	org: string;
	beganAt: string;
	endedAt: string;
	rows: DmarcRow[];
};

const XML_MAX = 4 * 1024 * 1024;
const ROWS_MAX = 500;
const PARTS_MAX = 20;
const DEPTH_MAX = 4;
const open = { maxOutputLength: XML_MAX };

/** The first file of a ZIP archive, found by its directory at the end. */
function unzipFirst(b: Buffer): Buffer | null {
	const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (end < 0 || end + 20 > b.length) return null;
	const entry = b.readUInt32LE(end + 16);
	if (entry + 46 > b.length || b.readUInt32LE(entry) !== 0x02014b50) return null;
	const method = b.readUInt16LE(entry + 10);
	const size = b.readUInt32LE(entry + 20);
	const local = b.readUInt32LE(entry + 42);
	if (local + 30 > b.length) return null;
	const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
	const data = b.subarray(start, start + size);
	return method === 8 ? inflateRawSync(data, open) : method === 0 ? data : null;
}

/** The XML in an attachment, whatever its name says it is; null for anything else. */
export function xmlIn(b: Buffer): string | null {
	try {
		const plain =
			b[0] === 0x1f && b[1] === 0x8b
				? gunzipSync(b, open)
				: b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))
					? unzipFirst(b)
					: b.subarray(0, XML_MAX);
		const text = plain?.toString('utf8') ?? '';
		return /<feedback[\s>]/.test(text) ? text : null;
	} catch {
		// broken, or larger than a report is
		return null;
	}
}

/** The parts of a mail that hold something, decoded. */
function partsOf(mail: string, depth = 0): Buffer[] {
	const at = /\r?\n\r?\n/.exec(mail);
	if (!at) return [];
	const head = mail.slice(0, at.index).replace(/\r?\n[ \t]+/g, ' ');
	const body = mail.slice(at.index + at[0].length);
	const header = (name: string) =>
		new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(head)?.[1]?.trim() ?? '';
	const type = header('Content-Type');
	const boundary = /^multipart\//i.test(type)
		? /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(type)
		: null;
	if (boundary) {
		if (depth >= DEPTH_MAX) return [];
		return body
			.split(`--${boundary[1] ?? boundary[2]}`)
			.slice(1, PARTS_MAX + 1)
			.filter((p) => !p.startsWith('--'))
			.flatMap((p) => partsOf(p.replace(/^[ \t]*\r?\n/, ''), depth + 1));
	}
	const base64 = /^base64$/i.test(header('Content-Transfer-Encoding'));
	return [Buffer.from(body, base64 ? 'base64' : 'utf8')];
}

const tag = (xml: string, name: string): string =>
	new RegExp(`<${name}>\\s*([^<]{0,300}?)\\s*</${name}>`).exec(xml)?.[1] ?? '';
const plainName = (v: string): string =>
	v
		.replace(/&(amp|lt|gt|quot|apos);/g, ' ')
		.replace(/[^\p{L}\p{N} .,_@&()/-]/gu, '')
		.trim()
		.slice(0, 80);
const moment = (seconds: string): string | null => {
	const n = Number(seconds);
	return /^\d{9,11}$/.test(seconds) ? new Date(n * 1000).toISOString() : null;
};

export function parseDmarc(xml: string): DmarcReport | null {
	const range = /<date_range>[\s\S]*?<\/date_range>/.exec(xml)?.[0] ?? '';
	const policy = /<policy_published>[\s\S]*?<\/policy_published>/.exec(xml)?.[0] ?? '';
	const domain = tag(policy, 'domain').toLowerCase();
	const [beganAt, endedAt] = [moment(tag(range, 'begin')), moment(tag(range, 'end'))];
	if (!domain || !beganAt || !endedAt) return null;
	const rows: DmarcRow[] = [];
	for (const [row] of xml.matchAll(/<row>[\s\S]*?<\/row>/g)) {
		const ip = tag(row, 'source_ip');
		const count = Number(tag(row, 'count'));
		if (!isIP(ip) || !Number.isSafeInteger(count) || count < 1) continue;
		// one of the two in line with the sender's domain is enough
		const said = /<policy_evaluated>[\s\S]*?<\/policy_evaluated>/.exec(row)?.[0] ?? '';
		rows.push({ ip, count, pass: tag(said, 'dkim') === 'pass' || tag(said, 'spf') === 'pass' });
		if (rows.length === ROWS_MAX) break;
	}
	return { domain, org: plainName(tag(xml, 'org_name')) || '?', beganAt, endedAt, rows };
}

/** The report in a mail about one of these domains; null when it holds none. */
export function reportIn(mail: string, domain: string): DmarcReport | null {
	for (const part of partsOf(mail)) {
		const xml = xmlIn(part);
		const report = xml === null ? null : parseDmarc(xml);
		if (report?.domain === domain) return report;
	}
	return null;
}
