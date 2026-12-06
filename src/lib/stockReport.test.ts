import { describe, it, expect, beforeEach } from 'vitest';
import { usePPEStore } from '../store/useStore';
import { resetStore, store, STORE_KEEPER, HSE, ADMIN, EMPLOYEE, LOAN_SIGS } from '../test/storeTestUtils';
import { buildStockBalance, buildTree, buildStockCard, defaultFilters, checkAsOf, goLiveDate, exportTable, canViewStockValue, defaultCardRange } from './stockReport';

const user = (id: string) => store().employees.find(e => e.id === id)!;
const report = (over: Partial<ReturnType<typeof defaultFilters>> = {}, who = ADMIN, asOf?: string) => buildStockBalance(store() as any, user(who), { ...defaultFilters(), ...over }, asOf);
const totalOnHand = (r: ReturnType<typeof report>) => r.lines.reduce((s, l) => s + l.onHand, 0);

beforeEach(() => resetStore());

describe('Stock Balance (Story 1)', () => {
  it('one line per item, location, variant and batch, and totals match the balances', () => {
    const r = report();
    const balances = store().stockBalances.filter(b => !['loc-6'].includes(b.locationId)).reduce((s, b) => s + b.quantityOnHand, 0);
    expect(totalOnHand(r)).toBe(balances);
    const helmet = r.lines.find(l => l.itemCode === 'HELM-YEL' && l.locationId === 'loc-1')!;
    expect(helmet).toMatchObject({ batchNo: 'B-26-001', expiryDate: '2028-08-01', unitCost: 15.5, totalValue: 150 * 15.5 });
  });

  it('Scrap is hidden unless Include Scrap is ticked', () => {
    store().adjustStock({ type: 'OUT', reference: 'S', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -3, reasonCategory: 'Damaged in Store', reason: 'Water damage on shelf', submittedBy: STORE_KEEPER });
    expect(report().lines.some(l => l.locationId === 'loc-6')).toBe(false);
    expect(report({ includeScrap: true }).lines.some(l => l.locationId === 'loc-6' && l.onHand === 3)).toBe(true);
  });

  it('filters: location, location type, item, batch, expiry range', () => {
    expect(new Set(report({ locationIds: ['loc-3'] }).lines.map(l => l.locationId))).toEqual(new Set(['loc-3']));
    expect(report({ locationTypes: ['Used'] }).lines.every(l => l.locationType === 'Used')).toBe(true);
    expect(report({ itemIds: ['ppe-1'] }).lines.every(l => l.ppeItemId === 'ppe-1')).toBe(true);
    expect(report({ batchNo: 'b-26-003' }).lines.map(l => l.batchNo)).toEqual(['B-26-003']);
    expect(report({ expiryTo: '2027-12-31' }).lines.map(l => l.batchNo)).toEqual(['B-26-003']);
  });

  it('flags: Expired, Expiring Soon, Below Min (hidden without a Min Level), Zero Stock, Slow Moving', () => {
    usePPEStore.setState(s => ({ batches: s.batches.map(b => b.batchNumber === 'B-26-003' ? { ...b, expiryDate: new Date(Date.now() + 10 * 86400000).toISOString() } : b.batchNumber === 'B-26-005' ? { ...b, expiryDate: '2020-01-01' } : b) }));
    const r = report();
    expect(r.lines.find(l => l.batchNo === 'B-26-003')!.flags).toContain('Expiring Soon');
    expect(r.lines.find(l => l.batchNo === 'B-26-005')!.flags).toContain('Expired');
    expect(r.lines.find(l => l.itemCode === 'HELM-RED' && l.locationId === 'loc-1')!.flags).toContain('Below Min'); // 5 on hand, reorder 10
    store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === 'ppe-2')!, reorderLevel: 0, locationReorderLevels: [] } as any, 't');
    expect(report().lines.find(l => l.itemCode === 'HELM-RED' && l.locationId === 'loc-1')!.flags).not.toContain('Below Min');
    expect(report({ includeZero: true }).lines.some(l => l.flags.includes('Zero Stock'))).toBe(true);
    expect(r.lines.every(l => !l.flags.includes('Zero Stock'))).toBe(true);
    expect(r.lines.find(l => l.batchNo === 'B-26-001')!.flags).toContain('Slow Moving'); // no issue recorded in the ledger
  });

  it('the Flag filter keeps only the lines with that flag, KPI cards follow it', () => {
    const r = report({ flags: ['Below Min'] });
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.lines.every(l => l.flags.includes('Below Min'))).toBe(true);
    expect(r.kpis.itemsBelowMin).toBe(new Set(r.lines.map(l => `${l.ppeItemId}|${l.locationId}`)).size);
  });

  it('Pending In and Pending Out come from pending documents and do not change On Hand', () => {
    const before = totalOnHand(report());
    const priorIn = report().lines.find(x => x.batchNo === 'B-26-001' && x.locationId === 'loc-1')!.pendingIn; // the seed has a pending IN of its own
    store().adjustStock({ type: 'IN', reference: 'PI', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: 9, reasonCategory: 'Found in Store', reason: 'Waiting for approval', submittedBy: STORE_KEEPER, status: 'pending' });
    store().adjustStock({ type: 'OUT', reference: 'PO', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -4, reasonCategory: 'Written Off', reason: 'Waiting for approval too', submittedBy: STORE_KEEPER, status: 'pending' });
    const r = report();
    const l = r.lines.find(x => x.batchNo === 'B-26-001' && x.locationId === 'loc-1')!;
    expect(l.pendingIn).toBe(priorIn + 9);
    expect(l.pendingOut).toBe(4);
    expect(totalOnHand(r)).toBe(before);
  });

  it('a Store Keeper sees only the assigned locations, in filters, rows and totals', () => {
    const r = report({}, STORE_KEEPER);
    const mine = new Set(store().locations.filter(l => l.assignedStoreKeeperIds.includes(STORE_KEEPER)).map(l => l.id));
    expect(r.lines.every(l => mine.has(l.locationId))).toBe(true);
    expect(r.locationIds.every(id => mine.has(id))).toBe(true);
    expect(totalOnHand(r)).toBeLessThan(totalOnHand(report()));
  });

  it('without View Stock Value there is no cost, no value, no value KPI and none in the export', () => {
    expect(canViewStockValue(user(ADMIN))).toBe(true);
    expect(canViewStockValue(user(STORE_KEEPER))).toBe(false);
    const r = report({}, STORE_KEEPER);
    expect(r.kpis.totalValue).toBeNull();
    expect(r.lines.every(l => l.unitCost === undefined && l.totalValue === undefined)).toBe(true);
    expect(exportTable(r).headers).not.toContain('Total Value');
    expect(exportTable(report()).headers).toContain('Total Value');
  });

  it('the tree: Item then Location then Variant then Batch, or Location then Item; levels add up', () => {
    const r = report();
    const tree = buildTree(r, 'item');
    expect(tree.every(n => n.level === 'item' && n.children.every(c => c.level === 'location'))).toBe(true);
    const item = tree.find(n => n.label.startsWith('HELM-YEL'))!;
    expect(item.onHand).toBe(item.children.reduce((s, c) => s + c.onHand, 0));
    expect(item.children[0].children[0].children[0].level).toBe('batch');
    expect(buildTree(r, 'location').every(n => n.level === 'location')).toBe(true);
    expect(buildTree(r, 'item').reduce((s, n) => s + n.onHand, 0)).toBe(totalOnHand(r));
  });

  it('shows tracked serials under the batch', () => {
    const item = store().ppeItems.find(p => p.serialTracked);
    if (!item) return;
    const r = report({ itemIds: [item.id] });
    expect(r.lines.some(l => l.serials.length > 0)).toBe(true);
  });
});

describe('As-of date (Story 2)', () => {
  it('blocks a date before go-live and a future date', () => {
    const live = goLiveDate(store().ledger);
    expect(checkAsOf('2025-01-01', store().ledger)).toEqual({ ok: false, message: expect.stringContaining(live) });
    expect(checkAsOf('2999-01-01', store().ledger).ok).toBe(false);
    expect(checkAsOf(new Date().toISOString().slice(0, 10), store().ledger).ok).toBe(true);
  });

  it('today gives the same totals as the live report', () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(totalOnHand(report({}, ADMIN, today))).toBe(totalOnHand(report()));
  });

  it('a document approved after the date is not counted, a batch created later is not shown', () => {
    store().saveOpeningBalance({ id: 'gr', receiptType: 'Goods Receipt', locationId: 'loc-1', referenceDate: '2026-12-01', status: 'Pending Approval', preparedBy: STORE_KEEPER, createdAt: '2026-12-01',
      lines: [{ id: 'l', ppeItemId: 'ppe-1', attributes: { 'attr-3': 'val-3-1' }, batchNumber: 'GR-LATE', expiryDate: '2030-01-01', quantity: 40 }] } as any);
    store().approveOpeningBalance('gr', HSE);
    // approved "5 Dec": move the ledger date there, with the document dated 1 Dec
    usePPEStore.setState(s => ({ ledger: s.ledger.map(l => l.reference.startsWith('ADJ-GR') || l.documentId === 'gr' ? { ...l, date: '2026-12-05T09:00:00.000Z', docDate: '2026-12-01' } : l) }));
    const before = report({}, ADMIN, '2026-12-03', );
    const after = report({}, ADMIN, '2026-12-05');
    expect(before.lines.some(l => l.batchNo === 'GR-LATE')).toBe(false);
    expect(after.lines.find(l => l.batchNo === 'GR-LATE')!.onHand).toBe(40);
    expect(before.isPast).toBe(true);
    expect(before.lines.every(l => l.pendingIn === 0 && l.pendingOut === 0)).toBe(true);
  });

  it('flags are worked out against the as-of date', () => {
    usePPEStore.setState(s => ({ batches: s.batches.map(b => b.batchNumber === 'B-26-001' ? { ...b, expiryDate: '2026-12-10T00:00:00.000Z' } : b) }));
    expect(report({}, ADMIN, '2026-12-01').lines.find(l => l.batchNo === 'B-26-001')!.flags).not.toContain('Expired');
    const later = report({}, ADMIN, new Date().toISOString().slice(0, 10));
    expect(later.lines.find(l => l.batchNo === 'B-26-001')!.daysToExpiry).toBeDefined();
  });
});

describe('Stock Card (Story 3)', () => {
  it('the last running balance equals On Hand in the report for the same filters', () => {
    store().transferStock('ppe-1', 'loc-1', 'loc-3', 'B-26-001', 4, STORE_KEEPER);
    store().issueItem({ employeeId: EMPLOYEE, ppeItemId: 'ppe-1', locationId: 'loc-1', quantity: 2, batchNumber: 'B-26-001', issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER, ...LOAN_SIGS } as any);
    const range = defaultCardRange();
    const card = buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: ['loc-1'], batchNo: 'B-26-001', ...range });
    const r = report({ itemIds: ['ppe-1'], locationIds: ['loc-1'], batchNo: 'B-26-001' });
    expect(card[card.length - 1].balance).toBe(r.lines[0].onHand);
  });

  it('a transfer is Out in the source card and In in the target card', () => {
    store().transferStock('ppe-1', 'loc-1', 'loc-3', 'B-26-001', 4, STORE_KEEPER);
    const range = defaultCardRange();
    const src = buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: ['loc-1'], ...range }).filter(r => r.docType === 'Transfer');
    const dst = buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: ['loc-3'], ...range }).filter(r => r.docType === 'Transfer');
    expect([src[0].qtyOut, src[0].qtyIn]).toEqual([4, 0]);
    expect([dst[0].qtyIn, dst[0].qtyOut]).toEqual([4, 0]);
  });

  it('a range that starts after go-live opens with Balance brought forward; one from go-live does not', () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const later = buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: ['loc-1'], from: tomorrow, to: tomorrow });
    expect(later[0]).toMatchObject({ broughtForward: true, docType: 'Balance brought forward', balance: 150 });
    const all = buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: ['loc-1'], from: goLiveDate(store().ledger), to: tomorrow });
    expect(all[0].broughtForward).toBeUndefined();
  });

  it('a Draft or Pending document is not shown; a Store Keeper only sees assigned locations', () => {
    store().adjustStock({ type: 'IN', reference: 'PEND-1', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: 5, reasonCategory: 'Found in Store', reason: 'Not approved yet', submittedBy: STORE_KEEPER, status: 'pending' });
    const range = defaultCardRange();
    expect(buildStockCard(store() as any, user(ADMIN), { ppeItemId: 'ppe-1', locationIds: [], ...range }).some(r => r.reference === 'PEND-1')).toBe(false);
    const sk = buildStockCard(store() as any, user(STORE_KEEPER), { ppeItemId: 'ppe-1', locationIds: [], from: goLiveDate(store().ledger), to: range.to });
    expect(sk.every(r => r.location !== 'Site B Store')).toBe(true);
  });
});

describe('performance goal: 10,000 batch lines in under 3 seconds', () => {
  it('builds, shapes the tree and the export for 10,000 batch lines quickly', () => {
    const item = store().ppeItems.find(p => p.id === 'ppe-1')!;
    const ledger = Array.from({ length: 10000 }, (_, i) => ({
      id: `p${i}`, date: '2026-09-01T08:00:00.000Z', docType: 'Goods Receipt' as const, reference: `R${i}`, ppeItemId: item.id, locationId: i % 2 ? 'loc-1' : 'loc-3',
      batchNumber: `PERF-${i}`, variantKey: 'Red', qtyIn: 5, qtyOut: 0, doneBy: ADMIN,
    }));
    const batches = ledger.map((l, i) => ({ id: `pb${i}`, batchNumber: l.batchNumber, ppeItemId: item.id, locationId: l.locationId, quantity: 5, availableQty: 5, expiryDate: '2028-01-01', costPerUnit: 10, status: 'Active' as const, createdAt: l.date }));
    const state = { ...(store() as any), ledger: [...store().ledger, ...ledger], batches: [...store().batches, ...batches] };
    const t0 = performance.now();
    const r = buildStockBalance(state, user(ADMIN), defaultFilters());
    const tree = buildTree(r, 'item');
    const x = exportTable(r);
    const ms = performance.now() - t0;
    expect(r.lines.length).toBeGreaterThanOrEqual(10000);
    expect(tree.length).toBeGreaterThan(0);
    expect(x.rows.length).toBe(r.lines.length);
    expect(ms).toBeLessThan(3000);
  });
});