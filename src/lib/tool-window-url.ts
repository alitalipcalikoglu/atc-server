// The address that opens a tool window on the home page: `/?open=files&path=/srv`.
export const TOOL_WINDOWS = ['terminal', 'files', 'servers'] as const;
export type ToolWindow = (typeof TOOL_WINDOWS)[number];

const OPEN = 'open';
/** What a window may be told: a shell's folder; a listing's folder, order and page. */
const PARAMS: Record<ToolWindow, readonly string[]> = {
	terminal: ['cwd'],
	files: ['path', 'hidden', 'sort', 'order', 'page'],
	servers: []
};

export function openHref(tool: ToolWindow, params: URLSearchParams): string {
	const q = new URLSearchParams({ [OPEN]: tool });
	for (const key of [...PARAMS[tool], 'launch']) {
		const value = params.get(key);
		if (value !== null) q.set(key, value);
	}
	return `/?${q.toString()}`;
}

/** The window `url` asks for, with its parameters; null for an ordinary address. */
export function windowOf(url: URL): { tool: ToolWindow; params: URLSearchParams } | null {
	const tool = TOOL_WINDOWS.find((t) => t === url.searchParams.get(OPEN));
	if (!tool) return null;
	const params = new URLSearchParams();
	for (const key of PARAMS[tool]) {
		const value = url.searchParams.get(key);
		if (value !== null) params.set(key, value);
	}
	return { tool, params };
}

/** The same address without the window: a reload must not open it again. */
export function withoutWindow(url: URL): URL {
	const out = new URL(url);
	const asked = windowOf(url);
	if (asked) for (const key of [OPEN, ...PARAMS[asked.tool]]) out.searchParams.delete(key);
	return out;
}
