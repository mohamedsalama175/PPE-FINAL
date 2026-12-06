/**
 * Where returned stock goes (BD-I471, BD-I472) and what a returned unit keeps.
 * Pure functions over the store arrays: they either fail with a message (nothing changes)
 * or return the complete new arrays, like the serial engine.
 */
import { Batch, Location, ScrapEntry, StockBalance, StockMovement } from '../types';
import { generateId } from '../lib/utils';
import { addDays, differenceInCalendarDays } from 'date-fns';

export type ReturnCondition = 'good' | 'damaged' | 'worn_out' | 'lost';

export const isScrapLoc = (l?: Location) => !!l && (l.stockCondition === 'Scrap' || l.locationType === 'Scrap');
export const isUsedLoc = (l?: Location) => !!l && (l.stockCondition === 'Used' || l.locationType === 'Used');

/**
 * The active Used or Scrap location of the SAME site as `originLocationId`.
 * There is no fallback to another site: a site without one blocks the return.
 */
export function findSiteLocation(locations: Location[], originLocationId: string, kind: 'Used' | 'Scrap'): Location | undefined {
  const origin = locations.find(l => l.id === originLocationId);
  if (!origin) return undefined;
  return locations.find(l =>
    l.active && !l.deletedAt && l.site === origin.site && (kind === 'Scrap' ? isScrapLoc(l) : isUsedLoc(l))
  );
}

export const missingSiteLocationMessage = (kind: 'Used' | 'Scrap', origin?: Location) =>
  `No ${kind} location is set up for this site${origin?.site ? ` (${origin.site})` : ''}. Ask an Admin to configure one.`;

/** Days of life left on an issued item at `now`, never below zero. Undefined when it has no replacement date. */
export function remainingLifespanDays(expectedReplacementDate: string | undefined, now = new Date()): number | undefined {
  if (!expectedReplacementDate) return undefined;
  return Math.max(0, differenceInCalendarDays(new Date(expectedReplacementDate), now));
}

/** Replacement date for an item whose clock does not restart (reused stock keeps what it had). */
export function replacementDateFromRemaining(issueDate: Date, remainingDays: number): string {
  return addDays(issueDate, remainingDays).toISOString();
}

export interface ReturnStockInput {
  locations: Location[];
  stockBalances: StockBalance[];
  batches: Batch[];
  stockMovements: StockMovement[];
  scrapEntries: ScrapEntry[];
  ppeItemId: string;
  quantity: number;
  condition: ReturnCondition;
  /** Damaged / Worn Out only scrap when the item was physically received. */
  physicallyReceived: boolean;
  originLocationId: string;
  originBatchNumber?: string;
  remainingDays?: number;
  /** A tracked item is followed by its serial units, so no batch is created for it. */
  tracked: boolean;
  reference: string;
  relatedId: string;
  userId: string;
  label: string; // e.g. "Return", "Loan line returned"
}

export type ReturnStockResult =
  | { ok: false; message: string }
  | {
      ok: true;
      stockBalances: StockBalance[];
      batches: Batch[];
      stockMovements: StockMovement[];
      scrapEntries: ScrapEntry[];
      usedLocationId?: string;
      scrapLocationId?: string;
      /** Stock that arrived, for the ledger: where, in which batch, how much. */
      moves: { locationId: string; batchNumber: string; qty: number }[];
    };

const bump = (balances: StockBalance[], ppeItemId: string, locationId: string, delta: number): StockBalance[] => {
  const next = [...balances];
  const idx = next.findIndex(b => b.ppeItemId === ppeItemId && b.locationId === locationId);
  if (idx >= 0) next[idx] = { ...next[idx], quantityOnHand: next[idx].quantityOnHand + delta };
  else next.push({ id: generateId(), ppeItemId, locationId, quantityOnHand: delta, quarantinedOnHand: 0 });
  return next;
};

export function applyReturnStock(p: ReturnStockInput): ReturnStockResult {
  const origin = p.locations.find(l => l.id === p.originLocationId);
  const now = new Date().toISOString();

  // Lost: no item, no stock movement.
  if (p.condition === 'lost') {
    return { ok: true, stockBalances: p.stockBalances, batches: p.batches, stockMovements: p.stockMovements, scrapEntries: p.scrapEntries, moves: [] };
  }

  if (p.condition === 'good') {
    const used = findSiteLocation(p.locations, p.originLocationId, 'Used');
    if (!used) return { ok: false, message: missingSiteLocationMessage('Used', origin) };

    let batches = p.batches;
    if (!p.tracked) {
      // Returned Good stock becomes its own Reused batch: it keeps its remaining lifespan and is never mixed with New.
      const source = p.batches.find(b => b.batchNumber === p.originBatchNumber && b.ppeItemId === p.ppeItemId);
      const batchNumber = `RET-${p.reference}`;
      const idx = p.batches.findIndex(b => b.batchNumber === batchNumber && b.ppeItemId === p.ppeItemId && b.locationId === used.id);
      if (idx >= 0) {
        const cur = p.batches[idx];
        batches = [...p.batches];
        batches[idx] = {
          ...cur,
          quantity: cur.quantity + p.quantity,
          availableQty: cur.availableQty + p.quantity,
          status: 'Active',
          remainingLifespanDays: p.remainingDays === undefined ? cur.remainingLifespanDays : Math.min(cur.remainingLifespanDays ?? p.remainingDays, p.remainingDays),
        };
      } else {
        batches = [...p.batches, {
          id: generateId(),
          batchNumber,
          ppeItemId: p.ppeItemId,
          locationId: used.id,
          quantity: p.quantity,
          availableQty: p.quantity,
          quarantinedQty: 0,
          isQuarantined: false,
          isReused: true,
          remainingLifespanDays: p.remainingDays,
          expiryDate: source?.expiryDate || new Date(new Date().setFullYear(new Date().getFullYear() + 2)).toISOString(),
          costPerUnit: source?.costPerUnit,
          status: 'Active',
          createdAt: now,
        }];
      }
    }
    return {
      ok: true,
      stockBalances: bump(p.stockBalances, p.ppeItemId, used.id, p.quantity),
      batches,
      stockMovements: [...p.stockMovements, {
        id: generateId(), type: 'in', ppeItemId: p.ppeItemId, locationId: used.id, quantity: p.quantity,
        reason: `${p.label} (Good -> Used, Reused) [${p.reference}]`, reference: p.reference, createdBy: p.userId, createdAt: now,
      }],
      scrapEntries: p.scrapEntries,
      usedLocationId: used.id,
      moves: [{ locationId: used.id, batchNumber: p.tracked ? '' : `RET-${p.reference}`, qty: p.quantity }],
    };
  }

  // Damaged / Worn Out
  if (!p.physicallyReceived) {
    return { ok: false, message: 'Physical receipt must be confirmed for damaged or worn out items.' };
  }
  const scrap = findSiteLocation(p.locations, p.originLocationId, 'Scrap');
  if (!scrap) return { ok: false, message: missingSiteLocationMessage('Scrap', origin) };
  return {
    ok: true,
    stockBalances: bump(p.stockBalances, p.ppeItemId, scrap.id, p.quantity),
    batches: p.batches,
    stockMovements: [...p.stockMovements, {
      id: generateId(), type: 'in', ppeItemId: p.ppeItemId, locationId: scrap.id, quantity: p.quantity,
      reason: `${p.label} (${p.condition === 'damaged' ? 'Damaged' : 'Worn Out'} -> Scrap) [${p.reference}]`, reference: p.reference, createdBy: p.userId, createdAt: now,
    }],
    scrapEntries: [...p.scrapEntries, {
      id: generateId(), ppeItemId: p.ppeItemId, locationId: scrap.id, batchNumber: p.originBatchNumber, quantity: p.quantity,
      reason: `Auto-scrapped from return (Condition: ${p.condition}) [${p.reference}]`, relatedReferenceId: p.relatedId,
      reversed: false, scrappedBy: p.userId, createdAt: now,
    }],
    scrapLocationId: scrap.id,
    moves: [{ locationId: scrap.id, batchNumber: '', qty: p.quantity }],
  };
}
