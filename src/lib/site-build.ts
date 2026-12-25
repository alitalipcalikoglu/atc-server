// What the panel suggests for a static site that is built, and how its commands are read.
export const DEFAULT_BUILD = {
	// with dev packages: the tools that build are among them
	commands: 'npm ci --include=dev\nnpm run build',
	output: 'dist'
};

/** One command a line; empty lines and comments are left out. */
export const buildCommands = (text: string): string[] =>
	text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l !== '' && !l.startsWith('#'));

/** What the page shows of a site's build. */
export type SiteBuildView = {
	on: boolean;
	commands: string;
	rootDir: string;
	output: string;
	nodeVersion: string;
	env: string;
};
