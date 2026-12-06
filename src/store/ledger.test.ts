import { describe, it, expect, beforeEach } from 'vitest';
import { resetStore, store, STORE_KEEPER, HSE, EMPLOYEE, SIGS, LOAN_SIGS } from '../test/storeTestUtils';

/** The ledger is the base of the Stock Balance report, the as-of date and the Stock Card: it has to match the balances. */
const sumByItemLocation = () => {
  const m = new Map<string, number>();
  for (const l of store().ledger) {
    const k = `${l.ppeItemId}|${l.locationId}`;
    m.set(k, (m.get(k) || 0) + l.qtyIn - l.qtyOut);
  }
  return m;
};
const expectLedgerMatchesBalances = () => {
  const sums = sumByItemLocation();
  const keys = new Set([...sums.keys(), ...store().stockBalances.map(b => `${b.ppeItemId}|${b.locationId}`)]);
  for (const k of keys) {
    const [item, loc] = k.split('|');
    const bal = store().stockBalances.find(b => b.ppeItemId === item && b.locationId === loc)?.quantityOnHand || 0;
    expect(sums.get(k) || 0, `ledger vs balance for ${k}`).toBe(bal);
  }
};

beforeEach(() => resetStore());

describe('stock ledger', () => {
  it('starts equal to the balances', () => expectLedgerMatchesBalances());

  it('stays equal through issue, return, replace, loan, transfer, stock IN/OUT, count and goods receipt', () => {
    const issue = (extra = {}) => store().issueItem({ employeeId: EMPLOYEE, ppeItemId: 'ppe-1', locationId: 'loc-1', quantity: 3, batchNumber: 'B-26-001', issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER, ...LOAN_SIGS, ...extra } as any);
    const a = issue();
    store().returnItem(a.id, 'good', true, STORE_KEEPER, { quantity: 1, ...SIGS });
    store().returnItem(a.id, 'damaged', true, STORE_KEEPER, { quantity: 1, ...SIGS });
    store().returnItem(a.id, 'lost', false, STORE_KEEPER, { quantity: 1, ...SIGS });
    const old = issue({ quantity: 1 });
    issue({ quantity: 1, replace: { issuanceId: old.id, condition: 'good' } });
    const loan = store().issueLoan({ holderName: 'C', holderType: 'Contractor', companyName: 'X', contactNumber: '1', hostEmployeeId: 'emp-2', locationId: 'loc-1', expectedReturnDate: '2030-01-01', items: [{ ppeItemId: 'ppe-1', quantity: 2, batchNumber: 'B-26-001' }], ...LOAN_SIGS, issuedBy: STORE_KEEPER } as any);
    const line = store().issuances.find(i => i.id === loan.id)!.lines![0];
    store().returnLoan({ loanId: loan.id!, returnedLines: [{ lineId: line.id, quantity: 1, condition: 'good' }, ], ...LOAN_SIGS, returnedBy: STORE_KEEPER });
    store().returnLoan({ loanId: loan.id!, returnedLines: [{ lineId: line.id, quantity: 1, condition: 'damaged' }], ...LOAN_SIGS, returnedBy: STORE_KEEPER });
    store().transferStock('ppe-1', 'loc-1', 'loc-3', 'B-26-001', 4, STORE_KEEPER);
    store().adjustStock({ type: 'IN', reference: 'ADJ-IN-L', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: 5, reasonCategory: 'Found in Store', reason: 'Found behind shelf', submittedBy: STORE_KEEPER });
    store().adjustStock({ type: 'OUT', reference: 'ADJ-OUT-L', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -2, reasonCategory: 'Damaged in Store', reason: 'Water leak damage', submittedBy: STORE_KEEPER });
    store().adjustStock({ type: 'OUT', reference: 'ADJ-OUT-L2', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -1, reasonCategory: 'Lost or Stolen', reason: 'Went missing today', submittedBy: STORE_KEEPER });
    const b = store().batches.find(x => x.batchNumber === 'B-26-001' && x.locationId === 'loc-1')!;
    const cnt = store().adjustStock({ type: 'COUNT', reference: 'ADJ-CNT-L', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', countedQty: b.availableQty + (b.quarantinedQty || 0) - 3, reason: 'Annual count 3 missing', submittedBy: STORE_KEEPER });
    store().reviewAdjustment(cnt.id!, 'approved', HSE);
    store().saveOpeningBalance({ id: 'gr-l', receiptType: 'Goods Receipt', locationId: 'loc-1', referenceDate: '2026-12-01', status: 'Pending Approval', preparedBy: STORE_KEEPER, createdAt: '2026-12-01',
      lines: [{ id: 'l', ppeItemId: 'ppe-1', attributes: { 'attr-3': 'val-3-1' }, batchNumber: 'GR-L', expiryDate: '2030-01-01', quantity: 7 }] } as any);
    store().approveOpeningBalance('gr-l', HSE);
    expectLedgerMatchesBalances();
  });

  it('writes nothing for a Draft, a Pending document or a quarantine', () => {
    const before = store().ledger.length;
    store().adjustStock({ type: 'IN', reference: 'P', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: 5, reasonCategory: 'Found in Store', reason: 'Pending one', submittedBy: STORE_KEEPER, status: 'pending' });
    store().adjustStock({ type: 'OUT', reference: 'Q', ppeItemId: 'ppe-1', locationId: 'loc-1', batchNumber: 'B-26-001', quantityDelta: -2, reasonCategory: 'Quarantined', reason: 'Inspection hold', submittedBy: STORE_KEEPER });
    expect(store().ledger.length).toBe(before);
  });

  it('every line carries the approval date, the document reference and who did it', () => {
    store().transferStock('ppe-1', 'loc-1', 'loc-3', 'B-26-001', 4, STORE_KEEPER);
    const lines = store().ledger.filter(l => l.docType === 'Transfer');
    expect(lines.map(l => [l.locationId, l.qtyIn, l.qtyOut])).toEqual([['loc-1', 0, 4], ['loc-3', 4, 0]]);
    expect(lines.every(l => l.reference.startsWith('TRF-') && !!l.date && l.doneBy === STORE_KEEPER)).toBe(true);
  });
});
