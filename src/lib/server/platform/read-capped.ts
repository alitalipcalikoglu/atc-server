/**
 * Reads a request body up to the cap; null when it is larger. Without `keep` the body is waited for
 * and thrown away piece by piece: nothing of it is held.
 */
export async function readCapped(
	request: Request,
	cap: number,
	keep = true
): Promise<Buffer | null> {
	const declared = Number(request.headers.get('content-length') ?? '0');
	if (declared > cap) return null;
	if (!request.body) return Buffer.alloc(0);
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = request.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > cap) {
			await reader.cancel();
			return null;
		}
		if (keep) chunks.push(value);
	}
	return Buffer.concat(chunks);
}
