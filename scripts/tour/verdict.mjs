// What of a tour (walk.mjs) looks abnormal, and the report that says it. Pure: scripts/tour.test.mjs.

/** Milliseconds and bytes from which something is written down as slow or large. */
export const LIMITS = {
	/** A page loaded from its address, until nothing is asked for any more. */
	load: 2000,
	/** The same page reached from the menu, a tab, a window. */
	menu: 1000,
	tab: 800,
	window: 700,
	/** One answer of the server. */
	call: 800,
	bytes: 400_000,
	/** Requests of one step. */
	calls: 15,
	/** Against the last tour: slower by half and by at least this much. */
	slowerBy: 300
};

/** The same request of every record as one: `/api/docker/c0ffee000001/stats` → `/api/docker/[id]/stats`. */
export function callName({ method, url }) {
	const { pathname } = new URL(url);
	const path = pathname
		.split('/')
		.map((part) =>
			/^\d+$/.test(part) ||
			/^[0-9a-f]{12,}$/i.test(part) ||
			/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part)
				? '[id]'
				: part
		)
		.join('/');
	return `${method} ${path}`;
}

/** Text no page should ever show: a value that was not there, printed as it is. */
const BROKEN_TEXT = /\b(undefined|NaN|Invalid Date|\[object Object\])\b|\[object Object\]/;
export const brokenText = (text) => BROKEN_TEXT.exec(text)?.[0] ?? null;

/** What is abnormal in one step: `{ kind, text }`, the worst first. */
export function abnormal(step, before) {
	const out = [];
	const say = (kind, text) => out.push({ kind, text });
	if (step.failed) say('hata', step.failed);
	for (const e of step.errors ?? []) say('hata', `konsol: ${e}`);
	for (const c of step.calls)
		if (c.status >= 400 || c.status === 0)
			say('hata', `${callName(c)} → ${c.status || 'yanıt gelmedi'}`);
	if (step.brokenText) say('görünüm', `ekranda "${step.brokenText}" yazıyor`);
	if (step.overflow > 1) say('görünüm', `yana ${step.overflow} px taşıyor`);
	if (step.shift > 0.1) say('görünüm', `yüklenirken içerik kayıyor (${step.shift.toFixed(2)})`);
	if (step.unsettled) say('hata', `yüklenmesi bitmedi: ${step.unsettled}`);
	else if (step.ms > LIMITS[step.kind])
		say('yavaş', `${Math.round(step.ms)} ms (sınır ${LIMITS[step.kind]} ms)`);
	if (before !== undefined && step.ms > before * 1.5 && step.ms - before > LIMITS.slowerBy)
		say('yavaş', `önceki turda ${Math.round(before)} ms, şimdi ${Math.round(step.ms)} ms`);
	for (const c of step.calls) {
		if (c.ms > LIMITS.call) say('yavaş', `${callName(c)}: ${Math.round(c.ms)} ms`);
		if (c.bytes > LIMITS.bytes) say('büyük', `${callName(c)}: ${kilobytes(c.bytes)}`);
	}
	const same = new Map();
	for (const c of step.calls) {
		const key = `${c.method} ${c.url}`;
		same.set(key, { call: c, n: (same.get(key)?.n ?? 0) + 1 });
	}
	for (const { call, n } of same.values())
		if (n > 1) say('tekrar', `${callName(call)} aynı adımda ${n} kez istendi`);
	if (step.calls.length > LIMITS.calls) say('tekrar', `${step.calls.length} istek yapıldı`);
	return out;
}

const kilobytes = (n) => `${Math.round(n / 1024)} KB`;
const at = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];
const cell = (s) => String(s).replaceAll('|', '\\|').replace(/\s+/g, ' ');
const table = (head, rows) =>
	[
		`| ${head.join(' | ')} |`,
		`| ${head.map(() => '---').join(' | ')} |`,
		...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)
	].join('\n');

/** Every request of the tour, one line for each kind of it, the slowest first. */
export function callSummary(steps) {
	const groups = new Map();
	for (const c of steps.flatMap((s) => s.calls)) {
		const name = callName(c);
		const g = groups.get(name) ?? { name, ms: [], bytes: 0, failed: 0 };
		g.ms.push(c.ms);
		g.bytes = Math.max(g.bytes, c.bytes);
		if (c.status >= 400 || c.status === 0) g.failed++;
		groups.set(name, g);
	}
	return [...groups.values()]
		.map(({ name, ms, bytes, failed }) => {
			ms.sort((a, b) => a - b);
			return { name, count: ms.length, median: at(ms, 0.5), max: ms.at(-1), bytes, failed };
		})
		.sort((a, b) => b.max - a.max);
}

export const KINDS = {
	load: 'Sayfa (adresten)',
	menu: 'Sayfa (menüden)',
	tab: 'Sekme',
	window: 'Pencere'
};
export const stepKey = (s) => `${s.kind} ${s.where}`;

/** The report in Markdown. `last`: the steps of the tour before this one. */
export function report({ steps, skipped = [], url, version, started, seconds }, last = []) {
	const before = new Map(last.map((s) => [stepKey(s), s.ms]));
	const found = steps
		.map((s) => ({ s, faults: abnormal(s, before.get(stepKey(s))) }))
		.filter((x) => x.faults.length);
	const sums = Object.entries(KINDS).flatMap(([kind, title]) => {
		const ms = steps
			.filter((s) => s.kind === kind)
			.map((s) => s.ms)
			.sort((a, b) => a - b);
		return ms.length
			? [[title, ms.length, ...[at(ms, 0.5), at(ms, 0.95), ms.at(-1)].map(Math.round)]]
			: [];
	});
	return `# Arayüz turu

- Sunucu: ${url}, sürüm ${version || 'bilinmiyor'}
- Başlangıç: ${started}, süre: ${Math.round(seconds)} sn
- Adım: ${steps.length}, anormal görünen: ${found.length}

## Anormal görünenler

${
	found.length
		? table(
				['Yer', 'Tür', 'Ne', 'Görüntü'],
				found.flatMap(({ s, faults }) =>
					faults.map((f, i) => [
						i ? '' : `${KINDS[s.kind]}: ${s.where}`,
						f.kind,
						f.text,
						i || !s.shot ? '' : `[aç](${s.shot})`
					])
				)
			)
		: 'Yok.'
}

## Süreler (ms)

${table(['Adım', 'Sayı', 'Ortanca', '%95', 'En uzun'], sums)}

## API çağrıları

${table(
	['Çağrı', 'Sayı', 'Ortanca ms', 'En uzun ms', 'En büyük yanıt', 'Hata'],
	callSummary(steps).map((c) => [
		`\`${c.name}\``,
		c.count,
		Math.round(c.median),
		Math.round(c.max),
		kilobytes(c.bytes),
		c.failed || ''
	])
)}

## Bütün adımlar

${table(
	['Adım', 'Yer', 'ms', 'İstek', 'Önceki tur'],
	steps.map((s) => [
		KINDS[s.kind],
		s.where,
		Math.round(s.ms),
		s.calls.length,
		before.has(stepKey(s)) ? Math.round(before.get(stepKey(s))) : ''
	])
)}

## Açılmayanlar

${skipped.length ? skipped.map((x) => `- ${x}`).join('\n') : 'Yok.'}
`;
}
