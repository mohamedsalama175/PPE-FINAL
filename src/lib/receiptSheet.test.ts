import { describe, it, expect, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import { resetStore, store } from '../test/storeTestUtils';
import { buildReceiptTemplate, parseReceiptSheet, buildErrorSheet, sheetHeaders, MAX_SHEET_ROWS } from './receiptSheet';

/** BD-I521: template, upload with row checks, error sheet. loc-1: helmet (Color), gloves (Glove Size + Material). */
const DOC = { locationId: 'loc-1', referenceDate: '2026-12-01' };

async function filled(rows: (string | number)[][], mutate?: (ws: ExcelJS.Worksheet, wb: ExcelJS.Workbook) => void) {
  const buf = await buildReceiptTemplate(store(), 'loc-1');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet('Lines')!;
  for (let r = ws.rowCount; r >= 2; r--) ws.spliceRows(r, 1); // drop the example rows
  rows.forEach(r => ws.addRow(r));
  mutate?.(ws, wb);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
const row = (vals: Record<string, string | number>) => sheetHeaders(store()).map(h => vals[h] ?? '');

beforeEach(() => resetStore());

describe('template', () => {
  it('has one column per attribute defined in the system, a Reference sheet and dropdowns', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildReceiptTemplate(store(), 'loc-1'));
    const headers = sheetHeaders(store());
    expect(headers.slice(0, 2)).toEqual(['Item Code*', 'Item Name']);
    for (const a of store().attributes) expect(headers).toContain(a.name);
    expect(wb.getWorksheet('Lines')!.getRow(1).getCell(3).value).toBe(store().attributes.slice().sort((a, b) => a.code.localeCompare(b.code))[0].name);
    const colorCol = headers.indexOf('Color') + 1;
    expect(wb.getWorksheet('Lines')!.getCell(2, colorCol).dataValidation.type).toBe('list');
    const ref = wb.getWorksheet('Reference')!;
    expect(ref.getRow(2).getCell(1).value).toBeTruthy();
    expect(ref.rowCount).toBeGreaterThan(1);
  });

  it('a new attribute appears as a new column automatically', async () => {
    const before = sheetHeaders(store()).length;
    store().saveEntity('attributes', { id: 'attr-new', code: 'ZZ-NEW', name: 'Length', active: true, values: [{ id: 'v1', value: '1m', sortOrder: 1 }] } as any);
    expect(sheetHeaders(store()).length).toBe(before + 1);
  });
});

describe('upload', () => {
  it('loads valid rows, with attribute names turned into values', async () => {
    const buf = await filled([row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'U-1', 'Expiry*': '2030-06-30', 'Qty*': 20, 'Unit Cost': 120 })]);
    const res = await parseReceiptSheet(buf, store(), DOC, []);
    expect(res.errors).toEqual([]);
    expect(res.lines).toHaveLength(1);
    expect(res.lines[0]).toMatchObject({ ppeItemId: 'ppe-1', attributes: { 'attr-3': 'val-3-1' }, batchNumber: 'U-1', expiryDate: '2030-06-30', quantity: 20, costPerUnit: 120, variantKey: 'Red' });
  });

  it('rejects each bad row with its row number and reason, and still loads the good ones', async () => {
    const buf = await filled([
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'G-1', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // good
      row({ 'Item Code*': 'NOPE-1', 'Batch No*': 'X', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // unknown item
      row({ 'Item Code*': 'HELM-YEL', 'Batch No*': 'G-2', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // missing attribute
      row({ 'Item Code*': 'HELM-YEL', Color: 'Purple', 'Batch No*': 'G-3', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // wrong value
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Clothing Size': 'M', 'Batch No*': 'G-4', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // extra attribute
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': '', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // no batch
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'G-5', 'Expiry*': '', 'Qty*': 5 }), // no expiry
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'G-6', 'Expiry*': '2030-01-01', 'Qty*': '' }), // no qty
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'G-1', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // duplicate in sheet
      row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'B-26-001', 'Expiry*': '2030-01-01', 'Qty*': 5 }), // batch exists
    ]);
    const res = await parseReceiptSheet(buf, store(), DOC, []);
    expect(res.lines.map(l => l.batchNumber)).toEqual(['G-1']);
    expect(res.errors.map(e => e.row)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const reasons = res.errors.map(e => e.reason);
    expect(reasons[0]).toMatch(/Unknown item code NOPE-1/);
    expect(reasons[1]).toMatch(/Color is required/);
    expect(reasons[2]).toMatch(/Purple is not a Color value/);
    expect(reasons[3]).toMatch(/not an attribute of its Item Group/);
    expect(reasons[4]).toMatch(/Batch No is required/);
    expect(reasons[5]).toMatch(/Expiry is required/);
    expect(reasons[6]).toMatch(/Qty must be a whole number above zero/);
    expect(reasons[7]).toMatch(/appear twice/);
    expect(reasons[8]).toMatch(/already exists at this location/);
  });

  it('a duplicate of a line already on the document is rejected', async () => {
    const buf = await filled([row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': 'D-1', 'Expiry*': '2030-01-01', 'Qty*': 5 })]);
    const existing = [{ id: 'e', ppeItemId: 'ppe-1', attributes: { 'attr-3': 'val-3-1' }, variantKey: 'Red', batchNumber: 'D-1', expiryDate: '2030-01-01', quantity: 1 }];
    const res = await parseReceiptSheet(buf, store(), DOC, existing as any);
    expect(res.lines).toHaveLength(0);
    expect(res.errors[0].reason).toMatch(/appear twice/);
  });

  it('serial items take one row per serial and merge into one line', async () => {
    const id = 'item-radio';
    store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === 'ppe-1')!, id, itemCode: 'RADIO-X', name: 'Radio', serialTracked: true, locationIds: ['loc-1'] } as any);
    const base = { 'Item Code*': 'RADIO-X', Color: 'Red', 'Batch No*': 'S-1', 'Expiry*': '2031-01-01', 'Qty*': 1 };
    const buf = await filled([row({ ...base, 'Serial No': 'sn-1' }), row({ ...base, 'Serial No': 'SN-2' }), row({ ...base, 'Qty*': 2, 'Serial No': 'SN-3' }), row({ ...base, 'Serial No': '' })]);
    const res = await parseReceiptSheet(buf, store(), DOC, []);
    expect(res.lines).toHaveLength(1);
    expect(res.lines[0]).toMatchObject({ serialNumbers: ['SN-1', 'SN-2'], quantity: 2 });
    expect(res.errors.map(e => e.reason)).toEqual([expect.stringMatching(/Qty 1/), expect.stringMatching(/Serial No is required/)]);
  });

  it('refuses an old template, a template of another location, a non-Excel file and a file that is too large', async () => {
    const oldTemplate = await filled([], (ws, wb) => { wb.getWorksheet('Meta')!.getCell('A1').value = JSON.stringify({ v: 0, headers: [], locationId: 'loc-1' }); });
    expect((await parseReceiptSheet(oldTemplate, store(), DOC, [])).fatal).toMatch(/out of date/);

    const added = await filled([], ws => { ws.getRow(1).getCell(sheetHeaders(store()).length + 1).value = 'Surprise'; });
    expect((await parseReceiptSheet(added, store(), DOC, [])).fatal).toMatch(/out of date/);

    const buf = await filled([]);
    expect((await parseReceiptSheet(buf, store(), { ...DOC, locationId: 'loc-3' }, [])).fatal).toMatch(/another location/);

    expect((await parseReceiptSheet(new TextEncoder().encode('not excel').buffer as ArrayBuffer, store(), DOC, [])).fatal).toMatch(/not a readable Excel/);

    const big = await filled(Array.from({ length: MAX_SHEET_ROWS + 1 }, (_, i) => row({ 'Item Code*': 'HELM-YEL', Color: 'Red', 'Batch No*': `B${i}`, 'Expiry*': '2030-01-01', 'Qty*': 1 })));
    expect((await parseReceiptSheet(big, store(), DOC, [])).fatal).toMatch(/more than 2,000 rows/);
  }, 30000);

  it('the error sheet is the same sheet with an Error column that can be fixed and uploaded again', async () => {
    const buf = await filled([row({ 'Item Code*': 'HELM-YEL', Color: 'Purple', 'Batch No*': 'F-1', 'Expiry*': '2030-01-01', 'Qty*': 5 })]);
    const res = await parseReceiptSheet(buf, store(), DOC, []);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildErrorSheet(res.headers, res.errors));
    const ws = wb.getWorksheet('Lines')!;
    expect(ws.getRow(1).getCell(res.headers.length + 1).value).toBe('Error');
    expect(String(ws.getRow(2).getCell(res.headers.length + 1).value)).toMatch(/Row 2: Purple is not a Color value/);
    expect(ws.getRow(2).getCell(1).value).toBe('HELM-YEL');
  });
});
