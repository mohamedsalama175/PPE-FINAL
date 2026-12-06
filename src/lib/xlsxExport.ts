import ExcelJS from 'exceljs';
import { downloadBuffer } from './receiptSheet';

/** One sheet, the given columns, optional lines above the table (filters, date). */
export async function downloadXlsx(filename: string, sheetName: string, headers: string[], rows: (string | number)[][], titleLines: string[] = []) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  for (const t of titleLines) ws.addRow([t]).font = { italic: true };
  if (titleLines.length) ws.addRow([]);
  const head = ws.addRow(headers);
  head.font = { bold: true };
  rows.forEach(r => ws.addRow(r));
  ws.views = [{ state: 'frozen', ySplit: head.number }];
  headers.forEach((h, i) => { ws.getColumn(i + 1).width = Math.max(12, Math.min(40, h.length + 4)); });
  downloadBuffer((await wb.xlsx.writeBuffer()) as ArrayBuffer, filename);
}
