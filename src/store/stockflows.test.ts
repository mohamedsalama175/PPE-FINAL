import { describe, it, expect, beforeEach } from 'vitest';
import { resetStore, store, STORE_KEEPER, HSE } from '../test/storeTestUtils';
import { locationObStatus, usePPEStore } from './useStore';

/** BD-I515 Goods Receipt, BD-I516 Stock IN, BD-I517 Stock OUT, BD-I518 count adjustment. */
const ITEM = 'ppe-1'; // batch B-26-001 at loc-1 (Main Campus, Scrap loc-6)
const batchAt = (loc: string, no: string) => store().batches.find(b => b.batchNumber === no && b.ppeItemId === ITEM && b.locationId === loc)!;
const onHand = (loc: string) => store().stockBalances.find(b => b.ppeItemId === ITEM && b.locationId === loc)?.quantityOnHand || 0;

const LINE = { id: 'l1', ppeItemId: ITEM, attributes: { 'attr-3': 'val-3-1' }, batchNumber: 'GR-NEW-1', expiryDate: '2030-06-30', quantity: 40 }; // helmet: Color Red
const receipt = (extra: Record<string, unknown> = {}) => store().saveOpeningBalance({
  id: `gr-${Math.random()}`, receiptType: 'Goods Receipt', locationId: 'loc-1', referenceDate: '2026-12-01', status: 'Pending Approval',
  preparedBy: STORE_KEEPER, createdAt: '2026-12-01', lines: [LINE], ...extra,
} as any);
const lastReceiptId = () => store().openingBalances[store().openingBalances.length - 1].id;

beforeEach(() => resetStore());

describe('BD-I520 Goods Receipt', () => {
  it('always waits for approval, then creates the new batch and raises stock', () => {
    const before = onHand('loc-1');
    expect(receipt()).toMatchObject({ success: true });
    expect(store().batches.some(b => b.batchNumber === 'GR-NEW-1')).toBe(false);
    expect(store().approveOpeningBalance(lastReceiptId(), HSE).success).toBe(true);
    expect(batchAt('loc-1', 'GR-NEW-1')).toMatchObject({ quantity: 40, availableQty: 40, variantKey: 'Red' });
    expect(onHand('loc-1')).toBe(before + 40);
    expect(store().openingBalances.find(o => o.id === lastReceiptId())!.reference).toMatch(/^ADJ-GR-/);
  });

  it('saves and submits with no supplier and no delivery note', () => {
    expect(receipt({ supplier: '', deliveryNote: '' }).success).toBe(true);
  });

  it('works on a location with an approved Opening Balance and does not change it', () => {
    store().closeOpeningBalance('loc-1', HSE);
    expect(receipt().success).toBe(true);
    expect(store().approveOpeningBalance(lastReceiptId(), HSE).success).toBe(true);
    expect(store().locations.find(l => l.id === 'loc-1')!.openingBalanceClosed).toBe(true);
  });

  it('blocks a batch that already exists, and a batch posted while the receipt was pending', () => {
    const dup = receipt({ lines: [{ ...LINE, batchNumber: 'B-26-001' }] });
    expect(dup.success).toBe(false);
    expect(dup.message).toMatch(/Use Stock IN/);
    receipt();
    const first = lastReceiptId();
    receipt({ id: 'gr-second' });
    expect(store().approveOpeningBalance(first, HSE).success).toBe(true);
    const r = store().approveOpeningBalance('gr-second', HSE);
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/already exists/);
  });

  it('Draft can be cancelled, any status can be cloned, a rejection needs a reason', () => {
    receipt({ id: 'gr-draft', status: 'Draft' });
    expect(store().cancelOpeningBalance('gr-draft', STORE_KEEPER).success).toBe(true);
    expect(store().openingBalances.find(o => o.id === 'gr-draft')!.status).toBe('Cancelled');
    expect(store().saveOpeningBalance({ ...store().openingBalances.find(o => o.id === 'gr-draft')!, status: 'Draft' } as any).success).toBe(false);
    const clone = store().cloneOpeningBalance('gr-draft', STORE_KEEPER);
    expect(clone.success).toBe(true);
    expect(store().openingBalances.find(o => o.id === clone.id)).toMatchObject({ status: 'Draft', clonedFromId: 'gr-draft', receiptType: 'Goods Receipt' });

    receipt({ id: 'gr-pend' });
    store().rejectOpeningBalance('gr-pend', '');
    expect(store().openingBalances.find(o => o.id === 'gr-pend')!.status).toBe('Pending Approval');
    store().rejectOpeningBalance('gr-pend', 'Wrong delivery');
    expect(store().openingBalances.find(o => o.id === 'gr-pend')!.status).toBe('Rejected');
    expect(store().cloneOpeningBalance('gr-pend', STORE_KEEPER).success).toBe(true);
  });
});

describe('BD-I515 Opening Balance and the shared line rules', () => {
  beforeEach(() => usePPEStore.setState({ openingBalances: [], locations: store().locations.map(l => ({ ...l, openingBalanceClosed: false })) })); // start with every location Open
  const ob = (extra: Record<string, unknown> = {}) => store().saveOpeningBalance({
    id: `ob-${Math.random()}`, locationId: 'loc-2', referenceDate: '2026-12-01', status: 'Pending Approval',
    preparedBy: STORE_KEEPER, createdAt: '2026-12-01', lines: [{ ...LINE, ppeItemId: 'ppe-6', attributes: { 'attr-6': 'val-6-1' } }], ...extra,
  } as any);
  const rule = (line: Record<string, unknown>) => ob({ lines: [{ ...LINE, ...line }], locationId: 'loc-1' });

  it('rejects a line with a missing attribute, a value outside the group, or an attribute of another group', () => {
    expect(rule({ attributes: {} }).message).toMatch(/Color is required/);
    expect(rule({ attributes: { 'attr-3': 'val-1-3' } }).message).toMatch(/not one of the allowed values/);
    expect(rule({ attributes: { 'attr-3': 'val-3-1', 'attr-2': 'val-2-1' } }).message).toMatch(/not an attribute of its Item Group/);
  });

  it('rejects a missing batch or expiry, an unlinked item and a duplicate line', () => {
    expect(rule({ batchNumber: '' }).message).toMatch(/batch number is required/);
    expect(rule({ expiryDate: '' }).message).toMatch(/expiry date is required/);
    expect(ob({ locationId: 'loc-2', lines: [LINE] }).message).toMatch(/not linked to this location/); // helmet is only at loc-1 / loc-3
    expect(ob({ locationId: 'loc-1', lines: [LINE, { ...LINE, id: 'l2' }] }).message).toMatch(/appear twice/);
  });

  it('an expiry before the receipt date is a warning that has to be confirmed', () => {
    expect(rule({ expiryDate: '2020-01-01' }).message).toMatch(/Confirm to continue/);
    const okRes = ob({ locationId: 'loc-3', pastExpiryConfirmed: true, lines: [{ ...LINE, expiryDate: '2020-01-01' }] });
    expect(okRes.message).toBeUndefined();
    expect(okRes.success).toBe(true);
  });

  it('one Opening Balance per location: not while one is in progress, not after it is Done, a Goods Receipt first is fine', () => {
    expect(store().locations.find(l => l.id === 'loc-3')!.openingBalanceClosed).toBeFalsy();
    const lineAt3 = { ...LINE, id: 'x', batchNumber: 'OB-3-1' };
    const gr = receipt({ locationId: 'loc-3', lines: [lineAt3] });
    expect(gr.message).toBeUndefined();
    expect(gr.success).toBe(true); // GR came first
    const obA = ob({ id: 'ob-a', locationId: 'loc-3', lines: [{ ...lineAt3, batchNumber: 'OB-3-2' }] });
    expect(obA.message).toBeUndefined();
    expect(locationObStatus(store(), 'loc-3')).toBe('In Progress');
    expect(ob({ id: 'ob-b', locationId: 'loc-3', lines: [{ ...lineAt3, batchNumber: 'OB-3-3' }] }).message).toMatch(/already in progress/);
    expect(store().approveOpeningBalance('ob-a', HSE).success).toBe(true);
    expect(locationObStatus(store(), 'loc-3')).toBe('Done');
    expect(ob({ id: 'ob-c', locationId: 'loc-3', lines: [{ ...lineAt3, batchNumber: 'OB-3-4' }] }).message).toMatch(/already has its Opening Balance/);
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
