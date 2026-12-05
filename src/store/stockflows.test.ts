import { describe, it, expect, beforeEach } from 'vitest';
import { resetStore, store, STORE_KEEPER, HSE } from '../test/storeTestUtils';

/** BD-I515 Goods Receipt, BD-I516 Stock IN, BD-I517 Stock OUT, BD-I518 count adjustment. */
const ITEM = 'ppe-1'; // batch B-26-001 at loc-1 (Main Campus, Scrap loc-6)
const batchAt = (loc: string, no: string) => store().batches.find(b => b.batchNumber === no && b.ppeItemId === ITEM && b.locationId === loc)!;
const onHand = (loc: string) => store().stockBalances.find(b => b.ppeItemId === ITEM && b.locationId === loc)?.quantityOnHand || 0;

const receipt = (extra: Record<string, unknown> = {}) => store().saveOpeningBalance({
  id: `gr-${Math.random()}`, receiptType: 'Goods Receipt', supplier: 'ABC Safety', deliveryNote: 'DN-4471',
  locationId: 'loc-1', referenceDate: '2026-12-01', status: 'Pending Approval', preparedBy: STORE_KEEPER, createdAt: '2026-12-01',
  lines: [{ id: 'l1', ppeItemId: ITEM, batchNumber: 'GR-NEW-1', quantity: 40 }], ...extra,
} as any);

beforeEach(() => resetStore());

describe('BD-I515 Goods Receipt', () => {
  it('a receipt without a Risk Category III line posts straight away as a new batch', () => {
    const before = onHand('loc-1');
    const res = receipt();
    expect(res).toMatchObject({ success: true, applied: true });
    expect(batchAt('loc-1', 'GR-NEW-1')).toMatchObject({ quantity: 40, availableQty: 40 });
    expect(onHand('loc-1')).toBe(before + 40);
    expect(store().openingBalances.find(o => o.receiptType === 'Goods Receipt')!.reference).toMatch(/^ADJ-GR-/);
  });

  it('a Risk Category III line waits for approval', () => {
    store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === ITEM)!, riskCategory: 'III' } as any, 'test');
    const res = receipt();
    expect(res).toMatchObject({ success: true, applied: false });
    expect(store().batches.some(b => b.batchNumber === 'GR-NEW-1')).toBe(false);
  });

  it('needs supplier and delivery note, and only new batches', () => {
    expect(receipt({ deliveryNote: '' }).success).toBe(false);
    const dup = receipt({ lines: [{ id: 'l1', ppeItemId: ITEM, batchNumber: 'B-26-001', quantity: 5 }] });
    expect(dup.success).toBe(false);
    expect(dup.message).toMatch(/Use Stock IN/);
  });

  it('stays open after the location Opening Balance is closed', () => {
    store().closeOpeningBalance('loc-1', HSE);
    expect(receipt()).toMatchObject({ success: true, applied: true });
  });
});

describe('BD-I516 Stock IN', () => {
  const stockIn = (batchNumber: string) => store().adjustStock({
    type: 'IN', reference: 'ADJ-IN-T', ppeItemId: ITEM, locationId: 'loc-1', batchNumber, quantityDelta: 5,
    reasonCategory: 'Found in Store', reason: 'Box found behind shelf C', submittedBy: STORE_KEEPER,
  });
  it('adds to an existing batch', () => {
    const before = batchAt('loc-1', 'B-26-001').availableQty;
    expect(stockIn('B-26-001').success).toBe(true);
    expect(batchAt('loc-1', 'B-26-001').availableQty).toBe(before + 5);
  });
  it('never creates a batch', () => {
    const r = stockIn('MADE-UP');
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/Goods Receipt/);
  });
});

describe('BD-I517 Stock OUT', () => {
  const out = (reasonCategory: string, qty = 2, loc = 'loc-1', batchNumber = 'B-26-001') => store().adjustStock({
    type: 'OUT', reference: `ADJ-OUT-${reasonCategory}`, ppeItemId: ITEM, locationId: loc, batchNumber, quantityDelta: -qty,
    reasonCategory, reason: 'Testing stock out reason', submittedBy: STORE_KEEPER,
  });
  it('Damaged in Store moves to the Scrap location of the site', () => {
    const scrap = onHand('loc-6');
    expect(out('Damaged in Store').success).toBe(true);
    expect(onHand('loc-6')).toBe(scrap + 2);
  });
  it('Lost or Stolen and Written Off leave stock with no Scrap movement', () => {
    const scrap = onHand('loc-6');
    const before = onHand('loc-1');
    expect(out('Lost or Stolen').success).toBe(true);
    expect(out('Written Off').success).toBe(true);
    expect(onHand('loc-6')).toBe(scrap);
    expect(onHand('loc-1')).toBe(before - 4);
  });
  it('Disposed only from a Scrap location', () => {
    expect(out('Disposed').success).toBe(false);
    out('Damaged in Store', 3);
    const scrap = onHand('loc-6');
    expect(out('Disposed', 3, 'loc-6', '').success).toBe(true);
    expect(onHand('loc-6')).toBe(scrap - 3);
  });
  it('blocks when the site has no Scrap location, and quantity above Available', () => {
    expect(out('Lost or Stolen', 999999).message).toMatch(/above Available/);
    store().saveEntity('locations', { ...store().locations.find(l => l.id === 'loc-6')!, active: false } as any);
    expect(out('Damaged in Store').message).toMatch(/No Scrap location is set up for this site/);
  });
});

describe('BD-I518 count adjustment', () => {
  const count = (countedQty: number, extra: Record<string, unknown> = {}) => store().adjustStock({
    type: 'COUNT', reference: 'ADJ-CNT-PPE-T', ppeItemId: ITEM, locationId: 'loc-1', batchNumber: 'B-26-001', countedQty,
    reason: 'Annual count, 3 missing', submittedBy: STORE_KEEPER, ...extra,
  });
  const sys = () => { const b = batchAt('loc-1', 'B-26-001'); return b.availableQty + (b.quarantinedQty || 0); };

  it('always waits for approval and moves nothing until then', () => {
    const before = onHand('loc-1');
    const res = count(sys() - 3);
    expect(res.success).toBe(true);
    const adj = store().stockAdjustments.find(a => a.id === res.id)!;
    expect(adj).toMatchObject({ type: 'COUNT', status: 'pending', quantityDelta: -3, systemQty: sys() });
    expect(onHand('loc-1')).toBe(before);
  });

  it('blocks no difference, negative counts and short reasons', () => {
    expect(count(sys()).success).toBe(false);
    expect(count(-1).success).toBe(false);
    expect(count(sys() - 1, { reason: 'short' }).success).toBe(false);
  });

  it('approval sets the batch to the counted quantity and keeps the variance', () => {
    const start = sys();
    const res = count(start - 3);
    expect(store().reviewAdjustment(res.id!, 'approved', HSE).success).toBe(true);
    expect(sys()).toBe(start - 3);
    expect(store().stockAdjustments.find(a => a.id === res.id)).toMatchObject({ status: 'approved', quantityDelta: -3, reviewedBy: HSE });
  });

  it('stock that moved while pending blocks the approval', () => {
    const res = count(sys() - 3);
    store().adjustStock({ type: 'OUT', reference: 'X', ppeItemId: ITEM, locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -1, reasonCategory: 'Written Off', reason: 'Moved meanwhile', submittedBy: STORE_KEEPER });
    const r = store().reviewAdjustment(res.id!, 'approved', HSE);
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/Re-count required/);
  });

  it('a rejection needs a reason and changes nothing', () => {
    const res = count(sys() + 2);
    const start = sys();
    expect(store().reviewAdjustment(res.id!, 'rejected', HSE).success).toBe(false);
    expect(store().reviewAdjustment(res.id!, 'rejected', HSE, 'Recount showed a miscount').success).toBe(true);
    expect(sys()).toBe(start);
    expect(store().stockAdjustments.find(a => a.id === res.id)).toMatchObject({ status: 'rejected', reviewReason: 'Recount showed a miscount' });
  });
});
