// Replaced at build time by scripts/build-agent.mjs (define).
declare const __AGENT_VERSION__: string | undefined;
export const AGENT_VERSION: string =
	typeof __AGENT_VERSION__ === 'string' ? __AGENT_VERSION__ : 'dev';
