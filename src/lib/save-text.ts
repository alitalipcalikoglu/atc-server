// Hands text made in the browser (a generated key) to the browser as a file download.
export function saveText(fileName: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = fileName;
	a.rel = 'noopener';
	document.body.append(a);
	a.click();
	a.remove();
	// the click has queued the download; the URL is released after it was read
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
