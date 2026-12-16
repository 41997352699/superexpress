import QRCode from 'qrcode';

function formatEmvField(id: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${id}${len}${value}`;
}

function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = (crc << 1) ^ 0x1021;
      } else {
        crc <<= 1;
      }
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function cleanPixKey(raw: string): string {
  const trimmed = raw.trim();
  // If numeric CNPJ/CPF/Phone formatting, normalize appropriately
  if (/^[\d.\-\/()\s+]+$/.test(trimmed)) {
    const digits = trimmed.replace(/\D/g, '');
    // Brazilian phone without country code (10 or 11 digits)
    if ((digits.length === 10 || digits.length === 11) && !trimmed.includes('/')) {
      return `+55${digits}`;
    }
    return digits;
  }
  return trimmed;
}

function sanitizeAscii(text: string, maxLen: number): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, '')
    .trim()
    .slice(0, maxLen) || 'MOTOBOY';
}

export function buildPixPayload(params: {
  pixKey: string;
  merchantName: string;
  merchantCity?: string;
  amount: number;
  txid?: string;
}): string {
  const key = cleanPixKey(params.pixKey);
  const gui = formatEmvField('00', 'br.gov.bcb.pix');
  const keyField = formatEmvField('01', key);
  const merchantAccount = formatEmvField('26', `${gui}${keyField}`);

  const name = sanitizeAscii(params.merchantName, 25);
  const city = sanitizeAscii(params.merchantCity || 'CURITIBA', 15);
  const txid = (params.txid || 'SE').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'SE';

  const parts = [
    formatEmvField('00', '01'),
    merchantAccount,
    formatEmvField('52', '0000'),
    formatEmvField('53', '986'),
    params.amount > 0 ? formatEmvField('54', params.amount.toFixed(2)) : '',
    formatEmvField('58', 'BR'),
    formatEmvField('59', name),
    formatEmvField('60', city),
    formatEmvField('62', formatEmvField('05', txid)),
    '6304',
  ].join('');

  return `${parts}${crc16Ccitt(parts)}`;
}

export async function generatePixQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}
