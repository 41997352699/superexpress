import type { ZoneRate } from '../types';

export interface ImportedRateRow {
  neighborhood: string;
  city: string;
  outbound_price: number;
  return_price: number;
}

function parsePtBrNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = String(val || '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!str) return 0;
  // Handle Brazilian comma decimal (e.g. "18,50") vs dot decimal ("18.50")
  const normalized = str.includes(',') ? str.replace(/\./g, '').replace(',', '.') : str;
  const num = parseFloat(normalized);
  return Number.isFinite(num) ? Math.max(0, num) : 0;
}

function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export async function parseLocalSpreadsheetFile(file: File): Promise<ImportedRateRow[]> {
  const [XLSX, buffer] = await Promise.all([import('xlsx'), file.arrayBuffer()]);
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const sheet = workbook.Sheets[firstSheetName];
  const matrix = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
  if (matrix.length === 0) return [];

  // Detect header row
  let headerIdx = 0;
  const firstRow = (matrix[0] || []).map((c) => normalizeHeader(String(c)));
  const looksLikeHeader = firstRow.some(
    (c) => c.includes('bairro') || c.includes('cidade') || c.includes('ida') || c.includes('retorno')
  );

  let idxBairro = 0;
  let idxCidade = 1;
  let idxIda = 2;
  let idxRetorno = 3;

  if (looksLikeHeader) {
    headerIdx = 1;
    firstRow.forEach((col, idx) => {
      if (col.includes('bairro')) idxBairro = idx;
      else if (col.includes('cidade') || col.includes('municipio')) idxCidade = idx;
      else if (col.includes('ida') || col.includes('valor')) idxIda = idx;
      else if (col.includes('retorno') || col.includes('volta')) idxRetorno = idx;
    });
  }

  const parsed: ImportedRateRow[] = [];
  for (let i = headerIdx; i < matrix.length; i++) {
    const row = matrix[i] || [];
    const neighborhood = String(row[idxBairro] || '').trim();
    const city = String(row[idxCidade] || 'Curitiba').trim();
    const outbound = parsePtBrNumber(row[idxIda]);
    const ret = parsePtBrNumber(row[idxRetorno]);
    if (neighborhood) {
      parsed.push({
        neighborhood,
        city: city || 'Curitiba',
        outbound_price: outbound,
        return_price: ret,
      });
    }
  }

  return parsed;
}

export function exportZoneToCsv(zoneName: string, rates: ZoneRate[]) {
  const header = 'Bairro;Cidade;Valor de Ida;Valor de Retorno';
  const lines = rates.map(
    (r) =>
      `"${r.neighborhood.replace(/"/g, '""')}";"${r.city.replace(/"/g, '""')}";${r.outbound_price.toFixed(2).replace('.', ',')};${r.return_price.toFixed(2).replace('.', ',')}`
  );
  const csvContent = `\uFEFF${[header, ...lines].join('\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tabela-${zoneName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function printZoneTablePdf(zoneName: string, rates: ZoneRate[], companyName: string) {
  const rowsHtml = rates
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.neighborhood)}</td><td>${escapeHtml(r.city)}</td><td style="text-align:right">R$ ${r.outbound_price.toFixed(2).replace('.', ',')}</td><td style="text-align:right">R$ ${r.return_price.toFixed(2).replace('.', ',')}</td></tr>`
    )
    .join('');

  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"/><title>${escapeHtml(zoneName)}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; color: #0f172a; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    p { font-size: 12px; color: #475569; margin: 0 0 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px; text-align: left; }
    th { background: #f1f5f9; }
  </style></head><body>
  <h1>${escapeHtml(companyName)} — ${escapeHtml(zoneName)}</h1>
  <p>Tabela de preços por bairro e cidade</p>
  <table><thead><tr><th>Bairro</th><th>Cidade</th><th style="text-align:right">Valor de Ida</th><th style="text-align:right">Valor de Retorno</th></tr></thead><tbody>${rowsHtml}</tbody></table>
  <script>window.onload = function(){ window.print(); }</script>
  </body></html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.src = url;
  document.body.appendChild(iframe);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60000);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

export function exportRowsToCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>
) {
  const headerLine = headers.map(escapeCsvCell).join(';');
  const bodyLines = rows.map((r) => r.map(escapeCsvCell).join(';'));
  const csvContent = `\uFEFF${[headerLine, ...bodyLines].join('\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtml(raw: string | number): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function printReportTable(
  title: string,
  subtitle: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  summaryLines: string[] = []
) {
  const thHtml = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const bodyHtml = rows
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
    .join('');
  const summaryHtml =
    summaryLines.length > 0
      ? `<div class="summary">${summaryLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
      : '';

  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; color: #0f172a; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    p { font-size: 12px; color: #475569; margin: 0 0 12px; }
    .summary { display: flex; flex-wrap: wrap; gap: 16px; background: #f8fafc; border: 1px solid #cbd5e1; padding: 10px 12px; border-radius: 6px; font-size: 12px; font-weight: bold; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 8px; text-align: left; }
    th { background: #18181b; color: #ffffff; }
  </style></head><body>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(subtitle)} · Gerado em ${escapeHtml(new Date().toLocaleString('pt-BR'))}</p>
  ${summaryHtml}
  <table><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>
  <script>window.onload = function(){ window.print(); }</script>
  </body></html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.src = url;
  document.body.appendChild(iframe);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60000);
}

