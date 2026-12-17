/** Steps that take back what was done so far; run in reverse when a later step fails. */
export class Undo {
	private steps: { label: string; run: () => unknown }[] = [];

	add(label: string, run: () => unknown): void {
		this.steps.push({ label, run });
	}

	/** Every step is tried, whatever happens to the others; what failed and why. */
	async rollback(emit: (line: string) => void): Promise<string[]> {
		const failed: string[] = [];
		for (const step of this.steps.splice(0).reverse()) {
			emit(`-- undo: ${step.label}`);
			try {
				await step.run();
			} catch (e) {
				const line = `${step.label}: ${e instanceof Error ? e.message : String(e)}`;
				emit(`!! ${line}`);
				failed.push(line);
			}
		}
		return failed;
	}
}
