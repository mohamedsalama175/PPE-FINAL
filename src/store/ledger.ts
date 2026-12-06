import { Batch, LedgerLine, LedgerDocType, StockBalance } from '../types';
import { generateId } from '../lib/utils';

export const GO_LIVE_DATE = '2026-08-01T08:00:00.000Z';

export interface LedgerInput {
  date?: string;
  docDate?: string;
  docType: LedgerDocType;
  reference: string;
  documentId?: string;
  ppeItemId: string;
  locationId: string;
  batchNumber?: string;
  variantKey?: string;
  /** Positive = stock in, negative = stock out. */
  qty: number;
  employeeId?: string;
  holderName?: string;
  doneBy: string;
  approvedBy?: string;
}

/** One ledger line from a signed quantity. A zero quantity writes nothing. */
export function ledgerLine(i: LedgerInput): LedgerLine | null {
  if (!i.qty) return null;
  return {
    id: generateId(),
    date: i.date || new Date().toISOString(),
    docDate: i.docDate,
    docType: i.docType,
    reference: i.reference,
    documentId: i.documentId,
    ppeItemId: i.ppeItemId,
    locationId: i.locationId,
    batchNumber: i.batchNumber || '',
    variantKey: i.variantKey || undefined,
    qtyIn: i.qty > 0 ? i.qty : 0,
    qtyOut: i.qty < 0 ? -i.qty : 0,
    employeeId: i.employeeId,
    holderName: i.holderName,
    doneBy: i.doneBy,
    approvedBy: i.approvedBy,
  };
}

export const ledgerLines = (inputs: LedgerInput[]): LedgerLine[] => inputs.map(ledgerLine).filter((l): l is LedgerLine => !!l);

/**
 * Opening lines for the data the app starts with, so the ledger matches the balances from day one:
 * one Opening Balance line per batch (its on-hand), and the rest of a location balance without a batch.
 */
export function seedLedger(balances: StockBalance[], batches: Batch[]): LedgerLine[] {
  const out: LedgerLine[] = [];
  for (const b of balances) {
    const mine = batches.filter(x => x.ppeItemId === b.ppeItemId && x.locationId === b.locationId);
    let left = b.quantityOnHand;
    for (const batch of mine) {
      const q = Math.min(left, batch.availableQty + (batch.quarantinedQty || 0));
      if (q <= 0) continue;
      left -= q;
      const l = ledgerLine({ date: batch.createdAt || GO_LIVE_DATE, docType: 'Opening Balance', reference: batch.openingBalanceId || 'OPENING', ppeItemId: b.ppeItemId, locationId: b.locationId, batchNumber: batch.batchNumber, variantKey: batch.variantKey, qty: q, doneBy: 'system', approvedBy: 'system' });
      if (l) out.push(l);
    }
    if (left > 0) {
      const l = ledgerLine({ date: GO_LIVE_DATE, docType: 'Opening Balance', reference: 'OPENING', ppeItemId: b.ppeItemId, locationId: b.locationId, qty: left, doneBy: 'system', approvedBy: 'system' });
      if (l) out.push(l);
    }
  }
  return out;
}
