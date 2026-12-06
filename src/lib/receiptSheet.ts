/**
 * BD-I521: Excel template and upload for Opening Balance and Goods Receipt lines.
 *
 * Template: sheet "Lines" has fixed columns plus one column per attribute defined in the system (each with a dropdown of its
 * values), and sheet "Reference" lists the items linked to the location. Upload: every row goes through the same line rules
 * as the document (validateReceiptLine); good rows become lines, bad rows come back with a reason, and can be downloaded as
 * the same sheet with an Error column.
 */
import ExcelJS from 'exceljs';
import { generateId } from './utils';
import { AppState, validateReceiptLine, receiptVariantKey } from '../store/useStore';
import { OpeningBalanceLine } from '../types';

export const MAX_SHEET_ROWS = 2000;
const TEMPLATE_VERSION = 1;

export interface SheetRowError { row: number; reason: string; cells: (string | number | null)[] }
export interface SheetParseResult {
  lines: OpeningBalanceLine[];
  errors: SheetRowError[];
  /** The whole file was refused (old template, too large, wrong location). */
  fatal?: string;
  headers: string[];
}

type Doc = { locationId: string; referenceDate: string; pastExpiryConfirmed?: boolean };
type St = Pick<AppState, 'ppeItems' | 'itemGroups' | 'attributes' | 'batches' | 'locations'>;

const activeAttributes = (st: St) => st.attributes.filter(a => a.active && !a.deletedAt).sort((a, b) => a.code.localeCompare(b.code));

/** Column headers of the Lines sheet, in order. Attribute columns follow the attributes defined now. */
export function sheetHeaders(st: St): string[] {
  return ['Item Code*', 'Item Name', ...activeAttributes(st).map(a => a.name), 'Batch No*', 'Expiry*', 'Qty*', 'Unit Cost', 'Serial No'];
}

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as { text?: string; result?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map(r => r.text).join('').trim();
    if (o.text !== undefined) return String(o.text).trim();
    if (o.result !== undefined) return cellText(o.result);
  }
  return String(v).trim();
};

export async function buildReceiptTemplate(st: St, locationId: string): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const attrs = activeAttributes(st);
  const headers = sheetHeaders(st);
  const lines = wb.addWorksheet('Lines');
  lines.addRow(headers).font = { bold: true };
  lines.views = [{ state: 'frozen', ySplit: 1 }];
  headers.forEach((h, i) => { lines.getColumn(i + 1).width = Math.max(14, h.length + 4); });

  // example rows from items linked to the location, so the layout is clear
  const linked = st.ppeItems.filter(p => p.active && !p.deletedAt && p.locationIds.includes(locationId));
  for (const item of linked.slice(0, 2)) {
    const group = st.itemGroups.find(g => g.id === item.itemGroupId);
    const row: (string | number)[] = [item.itemCode, item.name];
    for (const a of attrs) row.push(group?.attributeIds.includes(a.id) ? (a.values[0]?.value ?? '') : '');
    row.push('B-26-001', '2030-12-31', item.serialTracked ? 1 : 10, 100, item.serialTracked ? 'SN-0001' : '');
    lines.addRow(row);
  }

  // dropdown of each attribute's values, from a hidden Lists sheet
  const lists = wb.addWorksheet('Lists', { state: 'hidden' });
  attrs.forEach((a, i) => {
    lists.getColumn(i + 1).values = [a.name, ...a.values.slice().sort((x, y) => x.sortOrder - y.sortOrder).map(v => v.value)];
    const col = lines.getColumn(3 + i).letter;
    const colL = lists.getColumn(i + 1).letter;
    for (let r = 2; r <= MAX_SHEET_ROWS + 1; r++) {
      lines.getCell(`${col}${r}`).dataValidation = {
        type: 'list', allowBlank: true, formulae: [`Lists!$${colL}$2:$${colL}$${Math.max(2, a.values.length + 1)}`],
        showErrorMessage: true, errorTitle: 'Value not allowed', error: `Pick a ${a.name} from the list.`,
      };
    }
  });

  const ref = wb.addWorksheet('Reference');
  ref.addRow(['Item Code', 'Item Name', 'Item Group', 'Required attributes', 'Allowed values', 'Serial tracked']).font = { bold: true };
  for (const item of linked) {
    const group = st.itemGroups.find(g => g.id === item.itemGroupId);
    const ga = (group?.attributeIds || []).map(id => st.attributes.find(a => a.id === id)).filter(Boolean);
    ref.addRow([
      item.itemCode, item.name, group?.name || '-', ga.map(a => a!.name).join(', ') || '-',
      ga.map(a => `${a!.name}: ${a!.values.map(v => v.value).join(' / ')}`).join(' | ') || '-', item.serialTracked ? 'Yes' : 'No',
    ]);
  }
  ref.columns.forEach(c => { c.width = 28; });
  await ref.protect(generateId(), {}); // read-only

  // what an upload is checked against: an old template is refused
  const meta = wb.addWorksheet('Meta', { state: 'veryHidden' });
  meta.getCell('A1').value = JSON.stringify({ v: TEMPLATE_VERSION, headers, locationId });

  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export async function parseReceiptSheet(buffer: ArrayBuffer, st: AppState, doc: Doc, existing: OpeningBalanceLine[]): Promise<SheetParseResult> {
  const headers = sheetHeaders(st);
  const empty = (fatal: string): SheetParseResult => ({ lines: [], errors: [], fatal, headers });
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { return empty('This is not a readable Excel (.xlsx) file.'); }

  const sheet = wb.getWorksheet('Lines');
  const metaRaw = cellText(wb.getWorksheet('Meta')?.getCell('A1').value);
  let meta: { v?: number; headers?: string[]; locationId?: string } = {};
  try { meta = JSON.parse(metaRaw); } catch { /* handled below */ }
  const fileHeaders = sheet ? headers.map((_, i) => cellText(sheet.getRow(1).getCell(i + 1).value)) : [];
  const sameHeaders = fileHeaders.length === headers.length && fileHeaders.every((h, i) => h === headers[i]) && cellText(sheet?.getRow(1).getCell(headers.length + 1).value) === '';
  if (!sheet || meta.v !== TEMPLATE_VERSION || !sameHeaders || JSON.stringify(meta.headers) !== JSON.stringify(headers)) {
    return empty('This template is out of date: columns changed since it was downloaded. Download a new template.');
  }
  if (meta.locationId !== doc.locationId) return empty('This template was downloaded for another location. Download a new one for this location.');
  if (sheet.rowCount - 1 > MAX_SHEET_ROWS) return empty(`The file has more than ${MAX_SHEET_ROWS.toLocaleString()} rows.`);

  const attrs = activeAttributes(st);
  const lines: OpeningBalanceLine[] = [];
  const errors: SheetRowError[] = [];
  const seen = new Set<string>(); // item|variant|batch across the lines already on the document and this sheet
  const stState = st as unknown as AppState;
  for (const l of existing) seen.add(`${l.ppeItemId}|${receiptVariantKey(stState, l)}|${l.batchNumber}`);
  const serialLines = new Map<string, OpeningBalanceLine>(); // one row per serial: rows of the same item, variant and batch merge

  for (let r = 2; r <= sheet.rowCount; r++) {
    const cells = headers.map((_, i) => cellText(sheet.getRow(r).getCell(i + 1).value));
    if (cells.every(c => !c)) continue;
    const fail = (reason: string) => errors.push({ row: r, reason, cells });
    const [code, , ...rest] = cells;
    const attrCells = rest.slice(0, attrs.length);
    const [batch, expiry, qtyText, cost, serial] = rest.slice(attrs.length);

    const item = st.ppeItems.find(p => p.itemCode.toUpperCase() === code.toUpperCase());
    if (!code || !item) { fail(code ? `Unknown item code ${code}.` : 'Item Code is empty.'); continue; }
    if (!batch) { fail('Batch No is required.'); continue; }
    if (!expiry) { fail('Expiry is required.'); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || isNaN(new Date(expiry).getTime())) { fail('Expiry must be a date as YYYY-MM-DD.'); continue; }
    const qty = Number(qtyText);
    if (!qtyText || !Number.isInteger(qty) || qty <= 0) { fail('Qty must be a whole number above zero.'); continue; }

    // attributes by name -> value id; a value that is not one of the attribute's values is rejected here with its name
    const attributes: Record<string, string> = {};
    let attrError = '';
    attrs.forEach((a, i) => {
      const text = attrCells[i];
      if (!text) return;
      const v = a.values.find(x => x.value.toLowerCase() === text.toLowerCase());
      if (!v) attrError = attrError || `${text} is not a ${a.name} value.`;
      else attributes[a.id] = v.id;
    });
    if (attrError) { fail(attrError); continue; }

    const serialNo = serial ? serial.toUpperCase() : '';
    if (item.serialTracked) {
      if (!serialNo) { fail(`${item.itemCode} is serial tracked: Serial No is required, one row per serial.`); continue; }
      if (qty !== 1) { fail('Serial items take one row per serial with Qty 1.'); continue; }
    } else if (serialNo) { fail(`${item.itemCode} is not serial tracked: leave Serial No empty.`); continue; }

    const line: OpeningBalanceLine = {
      id: generateId(), ppeItemId: item.id, attributes, batchNumber: batch, expiryDate: expiry, quantity: qty,
      costPerUnit: cost ? Number(cost) || undefined : undefined,
      ...(item.serialTracked ? { serialNumbers: [serialNo] } : {}),
    };
    line.variantKey = receiptVariantKey(stState, line) || undefined;

    // rows of one serial item, variant and batch add up into one line
    const mergeKey = `${item.id}|${line.variantKey || ''}|${batch}`;
    if (item.serialTracked && serialLines.has(mergeKey)) {
      const target = serialLines.get(mergeKey)!;
      if ((target.serialNumbers || []).includes(serialNo)) { fail(`Serial ${serialNo} is repeated in the sheet.`); continue; }
      const clash = st.serialUnits?.some(u => u.ppeItemId === item.id && u.serial === serialNo);
      if (clash) { fail(`Serial ${serialNo} is already registered for this item.`); continue; }
      target.serialNumbers = [...(target.serialNumbers || []), serialNo];
      target.quantity = target.serialNumbers.length;
      continue;
    }
    if (item.serialTracked && st.serialUnits?.some(u => u.ppeItemId === item.id && u.serial === serialNo)) { fail(`Serial ${serialNo} is already registered for this item.`); continue; }

    const problem = validateReceiptLine(stState, doc, line, seen);
    if (problem) { fail(problem.replace(/^[^:]+:\s*/, '')); continue; }
    lines.push(line);
    if (item.serialTracked) serialLines.set(mergeKey, line);
  }
  return { lines, errors, headers };
}

/** The same sheet with an Error column holding only the rejected rows, to fix and upload again. */
export async function buildErrorSheet(headers: string[], errors: SheetRowError[]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Lines');
  ws.addRow([...headers, 'Error']).font = { bold: true };
  for (const e of errors) ws.addRow([...e.cells, `Row ${e.row}: ${e.reason}`]);
  ws.getColumn(headers.length + 1).width = 60;
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export function downloadBuffer(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
