#!/usr/bin/env node
// Ends the build when the texts of the pages did not get into it. Paraglide only warns when it cannot
// load the plugin that reads messages/*.json, and goes on without a single text: the build passed,
// and every page answered 500.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The keys of `messages` that `declared`, what the compiler wrote about its texts, does not name. */
export const missingTexts = (messages, declared) => {
	const there = new Set(
		[...declared.matchAll(/^export const (\w+)\b|\bas "([^"]+)"/gm)].map((x) => x[1] ?? x[2])
	);
	return Object.keys(messages).filter((k) => k !== '$schema' && !there.has(k));
};

function main() {
	const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
	let declared = '';
	try {
		// the build itself holds the texts in memory: this file is what it leaves of them
		declared = read('src/lib/paraglide/messages.virtual.d.ts');
	} catch {
		// none were compiled
	}
	for (const locale of JSON.parse(read('project.inlang/settings.json')).locales) {
		const missing = missingTexts(JSON.parse(read(`messages/${locale}.json`)), declared);
		if (missing.length === 0) continue;
		console.error(
			`${missing.length} texts of messages/${locale}.json are not in the build (${missing.slice(0, 3).join(', ')}): the message plugin of project.inlang/settings.json could not be read`
		);
		process.exit(1);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
