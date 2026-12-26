// QR codes as SVG markup made on the server from our own text (a 2FA URI, a VPN file).
import QRCode from 'qrcode';

export const qrSvg = (text: string): Promise<string> =>
	QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
