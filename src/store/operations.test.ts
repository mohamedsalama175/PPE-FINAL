import { describe, it, expect, beforeEach } from 'vitest';
import { resetStore, store, EMPLOYEE, STORE_KEEPER, ADMIN, SIGS, LOAN_SIGS } from '../test/storeTestUtils';

/** BD-I467 / I468 / I470 / I471 / I472: issue, Replace, kit, loan and return rules. */
const ITEM = 'ppe-1'; // stocked at loc-1 (Main Campus: Used loc-5, Scrap loc-6), batch B-26-001
const issue = (extra: Record<string, unknown> = {}) => store().issueItem({
  employeeId: EMPLOYEE, ppeItemId: ITEM, locationId: 'loc-1', quantity: 2, batchNumber: 'B-26-001',
  issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER, ...LOAN_SIGS, ...extra,
} as any);
const onHand = (item: string, loc: string) => store().stockBalances.find(b => b.ppeItemId === item && b.locationId === loc)?.quantityOnHand || 0;
const issuanceOf = (id: string) => store().issuances.find(i => i.id === id)!;

beforeEach(() => resetStore());

describe('BD-I472 return routing', () => {
  it('Good goes to the Used location of the same site as a Reused batch that keeps its remaining lifespan', () => {
    const res = issue();
    const before = onHand(ITEM, 'loc-5');
    const r = store().returnItem(res.id, 'good', true, STORE_KEEPER, { ...SIGS });
    expect(r.success).toBe(true);
    expect(onHand(ITEM, 'loc-5')).toBe(before + 2);
    const reused = store().batches.find(b => b.locationId === 'loc-5' && b.isReused && b.ppeItemId === ITEM)!;
    expect(reused).toBeTruthy();
    expect(reused.availableQty).toBe(2);
    expect(reused.remainingLifespanDays).toBeGreaterThan(0);
    expect(store().stockMovements.some(m => m.locationId === 'loc-5' && m.quantity === 2 && /Reused/.test(m.reason))).toBe(true);
  });

  it('a reused batch is issued again with the days it had left, the clock does not restart', () => {
    const first = issue({ issueDate: new Date(Date.now() - 100 * 86400000).toISOString() });
    const lifespanDays = Math.round((new Date(issuanceOf(first.id).expectedReplacementDate!).getTime() - Date.now()) / 86400000);
    store().returnItem(first.id, 'good', true, STORE_KEEPER, { ...SIGS });
    const reused = store().batches.find(b => b.locationId === 'loc-5' && b.isReused && b.ppeItemId === ITEM)!;
    expect(reused.remainingLifespanDays).toBe(lifespanDays);

    const again = store().issueItem({
      employeeId: 'emp-5', ppeItemId: ITEM, locationId: 'loc-5', quantity: 1, batchNumber: reused.batchNumber,
      issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER,
    } as any);
    expect(again.success).toBe(true);
    const days = Math.round((new Date(issuanceOf(again.id).expectedReplacementDate!).getTime() - Date.now()) / 86400000);
    expect(days).toBe(lifespanDays);
  });

  it('Damaged is scrapped at the Scrap location of the site and needs the physical receipt', () => {
    const res = issue();
    expect(store().returnItem(res.id, 'damaged', false, STORE_KEEPER, { ...SIGS }).success).toBe(false);
    const scrapBefore = onHand(ITEM, 'loc-6');
    expect(store().returnItem(res.id, 'damaged', true, STORE_KEEPER, { ...SIGS }).success).toBe(true);
    expect(onHand(ITEM, 'loc-6')).toBe(scrapBefore + 2);
    expect(store().scrapEntries[store().scrapEntries.length - 1]).toMatchObject({ locationId: 'loc-6', quantity: 2 });
  });

  it('a site without a Scrap location blocks a damaged return and nothing changes', () => {
    store().saveEntity('locations', { ...store().locations.find(l => l.id === 'loc-6')!, active: false } as any);
    const res = issue();
    const r = store().returnItem(res.id, 'damaged', true, STORE_KEEPER, { ...SIGS });
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/No Scrap location is set up for this site/);
    expect(issuanceOf(res.id).status).toBe('issued');
  });

  it('Lost closes the issuance as Lost with no stock movement', () => {
    const res = issue();
    const moves = store().stockMovements.length;
    const used = onHand(ITEM, 'loc-5');
    const scrap = onHand(ITEM, 'loc-6');
    expect(store().returnItem(res.id, 'lost', false, STORE_KEEPER, { ...SIGS }).success).toBe(true);
    expect(issuanceOf(res.id)).toMatchObject({ status: 'lost', closedAs: 'lost' });
    expect(store().stockMovements.length).toBe(moves);
    expect(onHand(ITEM, 'loc-5')).toBe(used);
    expect(onHand(ITEM, 'loc-6')).toBe(scrap);
  });

  it('both signatures are required, also for Lost', () => {
    const res = issue();
    expect(store().returnItem(res.id, 'lost', false, STORE_KEEPER, { storeKeeperSignature: 'x' }).success).toBe(false);
    expect(issuanceOf(res.id).status).toBe('issued');
  });

  it('a partial return keeps the quantity that was issued', () => {
    const res = issue({ quantity: 5 });
    store().returnItem(res.id, 'good', true, STORE_KEEPER, { quantity: 2, ...SIGS });
    expect(issuanceOf(res.id)).toMatchObject({ status: 'partially_returned', quantity: 3, issuedQuantity: 5 });
    expect(store().issuanceReturns.find(r => r.issuanceId === res.id)).toMatchObject({ quantity: 2, ppeItemId: ITEM, locationId: 'loc-1' });
  });
});

describe('BD-I467 Replace', () => {
  it('returns the old item and issues the new one together: old closed and linked, one pair of signatures', () => {
    const old = issue({ quantity: 1 });
    const usedBefore = onHand(ITEM, 'loc-5');
    const res = issue({ quantity: 1, replace: { issuanceId: old.id, condition: 'good' } });
    expect(res.success).toBe(true);
    expect(issuanceOf(old.id)).toMatchObject({ status: 'replaced', replacedByIssuanceId: res.id, replaceCondition: 'good' });
    expect(issuanceOf(res.id).replacesIssuanceId).toBe(old.id);
    expect(onHand(ITEM, 'loc-5')).toBe(usedBefore + 1);
    const ret = store().issuanceReturns.find(r => r.issuanceId === old.id)!;
    expect(ret).toMatchObject({ condition: 'good', storeKeeperSignature: LOAN_SIGS.storeKeeperSignature, employeeSignature: LOAN_SIGS.receiverSignature });
  });

  it('Replace with a Damaged old item scraps it in the same transaction', () => {
    const old = issue({ quantity: 1 });
    const scrapBefore = onHand(ITEM, 'loc-6');
    expect(issue({ quantity: 1, replace: { issuanceId: old.id, condition: 'damaged', physicalReceiptConfirmed: true } }).success).toBe(true);
    expect(onHand(ITEM, 'loc-6')).toBe(scrapBefore + 1);
  });

  it('new item out of stock: blocked and the old item stays with the employee', () => {
    const old = issue({ quantity: 1 });
    const snapshot = JSON.stringify([store().stockBalances, store().batches]);
    const res = issue({ quantity: 9999, replace: { issuanceId: old.id, condition: 'good' } });
    expect(res.success).toBe(false);
    expect(res.message).toMatch(/old item stays/i);
    expect(issuanceOf(old.id).status).toBe('issued');
    expect(JSON.stringify([store().stockBalances, store().batches])).toBe(snapshot);
  });

  it('a Replace that fails after the return rolls everything back', () => {
    store().saveEntity('locations', { ...store().locations.find(l => l.id === 'loc-6')!, active: false } as any);
    const old = issue({ quantity: 1 });
    const res = issue({ quantity: 1, replace: { issuanceId: old.id, condition: 'damaged', physicalReceiptConfirmed: true } });
    expect(res.success).toBe(false);
    expect(issuanceOf(old.id).status).toBe('issued');
  });

  it('needs both signatures and the old item must be the same employee\'s active issuance', () => {
    const old = issue({ quantity: 1 });
    expect(store().issueItem({ employeeId: EMPLOYEE, ppeItemId: ITEM, locationId: 'loc-1', quantity: 1, batchNumber: 'B-26-001', issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER, replace: { issuanceId: old.id, condition: 'good' } } as any).success).toBe(false);
    expect(issue({ employeeId: 'emp-5', quantity: 1, replace: { issuanceId: old.id, condition: 'good' } }).success).toBe(false);
    expect(issue({ quantity: 1, replacesIssuanceId: old.id }).success).toBe(false); // condition is required
  });

  it('quantity above Available is blocked at the store, not only on the form', () => {
    expect(issue({ quantity: 99999 }).success).toBe(false);
  });
});

describe('BD-I468 kit issue', () => {
  it('lists lines that could not be issued and still issues the rest in one group', () => {
    const res = store().issueKit({ employeeId: EMPLOYEE, kitId: 'kit-1', locationId: 'loc-1', quantity: 1, ...LOAN_SIGS, issuedBy: STORE_KEEPER });
    expect(res.success).toBe(true);
    expect(res.notIssued.length).toBeGreaterThan(0);
    expect(res.notIssued[0].reason).toMatch(/stock/i);
    const group = res.issuanceIds.map(id => issuanceOf(id).kitGroupId);
    expect(new Set(group).size).toBe(1);
    expect(group[0]).toBe(res.groupId);
  });

  it('two kits with the same item give two separate lines, each with its own variant', () => {
    const res = store().issueKit({
      employeeId: EMPLOYEE, locationId: 'loc-1', quantity: 1, issuedBy: STORE_KEEPER, ...LOAN_SIGS,
      lines: [
        { lineId: 'a', kitId: 'kit-1', ppeItemId: ITEM, qty: 1, variantKey: 'L' },
        { lineId: 'b', kitId: 'kit-2', ppeItemId: ITEM, qty: 1, variantKey: 'M' },
      ],
    });
    expect(res.success).toBe(true);
    const issued = res.issuanceIds.map(issuanceOf);
    expect(issued.map(i => i.variantKey).sort()).toEqual(['L', 'M']);
    expect(issued.map(i => i.kitId).sort()).toEqual(['kit-1', 'kit-2']);
  });

  it('a held item can be skipped or replaced', () => {
    const held = issue({ quantity: 1 });
    expect(store().activeHoldings(EMPLOYEE, ITEM).map(i => i.id)).toContain(held.id);
    const skip = store().issueKit({ employeeId: EMPLOYEE, locationId: 'loc-1', quantity: 1, issuedBy: STORE_KEEPER, ...LOAN_SIGS,
      lines: [{ lineId: 'a', kitId: 'kit-1', ppeItemId: ITEM, qty: 1, held: 'skip' }] });
    expect(skip.success).toBe(false);
    expect(skip.notIssued[0].reason).toMatch(/held/i);

    const rep = store().issueKit({ employeeId: EMPLOYEE, locationId: 'loc-1', quantity: 1, issuedBy: STORE_KEEPER, ...LOAN_SIGS,
      lines: [{ lineId: 'a', kitId: 'kit-1', ppeItemId: ITEM, qty: 1, held: 'replace', replaceIssuanceId: held.id, replaceCondition: 'good' }] });
    expect(rep.success).toBe(true);
    expect(issuanceOf(held.id).status).toBe('replaced');
  });

  it('an inactive item is not issued and is flagged', () => {
    store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === ITEM)!, active: false } as any, 'test');
    const res = store().issueKit({ employeeId: EMPLOYEE, locationId: 'loc-1', quantity: 1, issuedBy: STORE_KEEPER, ...LOAN_SIGS,
      lines: [{ lineId: 'a', kitId: 'kit-1', ppeItemId: ITEM, qty: 1 }] });
    expect(res.success).toBe(false);
    expect(res.notIssued[0].reason).toMatch(/inactive/i);
  });

  it('a failing line undoes the whole kit', () => {
    const before = store().issuances.length;
    const res = store().issueKit({ employeeId: EMPLOYEE, locationId: 'loc-1', quantity: 1, issuedBy: STORE_KEEPER, ...LOAN_SIGS,
      lines: [
        { lineId: 'a', kitId: 'kit-1', ppeItemId: ITEM, qty: 1 },
        { lineId: 'b', kitId: 'kit-1', ppeItemId: 'ppe-8', qty: 1, replaceIssuanceId: 'does-not-exist' },
      ] });
    expect(res.success).toBe(false);
    expect(store().issuances.length).toBe(before);
  });
});

describe('BD-I470 / I471 loans', () => {
  const loan = (extra: Record<string, unknown> = {}) => store().issueLoan({
    holderName: 'Contractor C', holderType: 'Contractor', companyName: 'ABC Construction', contactNumber: '01001234567',
    hostEmployeeId: 'emp-2', locationId: 'loc-1', expectedReturnDate: new Date(Date.now() + 86400000).toISOString(),
    items: [{ ppeItemId: ITEM, quantity: 1 }, { ppeItemId: 'ppe-8', quantity: 1 }], ...LOAN_SIGS, issuedBy: STORE_KEEPER, ...extra,
  } as any);

  it('blocks a loan without phone, company, host or both signatures', () => {
    const count = store().issuances.length;
    expect(loan({ contactNumber: '' }).success).toBe(false);
    expect(loan({ companyName: '' }).success).toBe(false);
    expect(loan({ hostEmployeeId: '' }).success).toBe(false);
    expect(loan({ receiverSignature: '' }).success).toBe(false);
    expect(store().issuances.length).toBe(count);
  });

  it('keeps the recipient, optional ID and the host as a reference', () => {
    const res = loan({ nationalId: '29001010101010' });
    expect(issuanceOf(res.id!)).toMatchObject({ holderName: 'Contractor C', nationalId: '29001010101010', hostEmployeeId: 'emp-2', isLoan: true });
  });

  it('a partial return leaves the loan open; Lost closes the line with no stock movement; both signatures are required', () => {
    const res = loan();
    const lines = issuanceOf(res.id!).lines!;
    const moves = store().stockMovements.length;
    expect(store().returnLoan({ loanId: res.id!, returnedLines: [{ lineId: lines[0].id, quantity: 1, condition: 'good' }], returnedBy: STORE_KEEPER }).success).toBe(false);
    expect(store().returnLoan({ loanId: res.id!, returnedLines: [{ lineId: lines[1].id, quantity: 1, condition: 'lost' }], ...LOAN_SIGS, returnedBy: STORE_KEEPER }).success).toBe(true);
    expect(store().stockMovements.length).toBe(moves);
    expect(issuanceOf(res.id!).status).toBe('issued');
    expect(store().issuanceReturns.find(r => r.lineId === lines[1].id)).toMatchObject({ condition: 'lost', storeKeeperSignature: LOAN_SIGS.storeKeeperSignature });

    expect(store().returnLoan({ loanId: res.id!, returnedLines: [{ lineId: lines[0].id, quantity: 1, condition: 'good' }], ...LOAN_SIGS, returnedBy: STORE_KEEPER }).success).toBe(true);
    expect(issuanceOf(res.id!).status).toBe('returned');
    expect(store().batches.some(b => b.isReused && b.locationId === 'loc-5')).toBe(true);
    expect(store().auditLogs.some(a => a.action === 'RETURN_LOAN' && /closed as Lost, recorded against the recipient Contractor C/.test(a.details || ''))).toBe(true);
  });

  it('cannot return more than is outstanding', () => {
    const res = loan();
    const lines = issuanceOf(res.id!).lines!;
    expect(store().returnLoan({ loanId: res.id!, returnedLines: [{ lineId: lines[0].id, quantity: 5, condition: 'good' }], ...LOAN_SIGS, returnedBy: ADMIN }).success).toBe(false);
  });
});
