/** How something is put right; shown by `StepGuide`. */
export type Guide = {
	steps: string[];
	/** Values and texts to enter somewhere else. */
	copies?: { label: string; value: string }[];
	links?: { text: string; href: string; external?: boolean }[];
};
