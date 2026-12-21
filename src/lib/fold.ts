/** Letters without case or marks, so "izleme" and "IZLEME" both find "İzleme". */
export const foldText = (text: string): string =>
	text.toLowerCase().replaceAll('ı', 'i').normalize('NFD').replace(/\p{M}/gu, '');
