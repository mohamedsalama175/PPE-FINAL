import { create } from 'zustand';
import { generateId } from '../lib/utils';
import * as mockData from './mockData';
import { 
  JobPosition, Location, Attribute, ItemGroup, PPEItem, Kit, Employee, 
  StockBalance, StockMovement, StockAdjustment, Issuance, IssuanceReturn, 
  ScrapEntry, ModuleSettings, BaseEntity, OpeningBalance, OpeningBalanceLine, Batch, AuditLog, LoanLineItem,
  UnitOfMeasure, SerialUnit, SerialEvent, SerialStatus, AppNotification, LedgerLine, SavedReportView, ReportSchedule, ReportFilters
} from '../types';
import { addDays, addMonths, addYears } from 'date-fns';
import { seedDefaultUnits, SystemFlags } from './migrations';
import { registerSerialUnits, moveSerialUnits, MoveParams } from './serialEngine';
import { SerialEntryError, validateSerialEntry } from '../lib/serials';
import { ledgerLines, seedLedger, LedgerInput } from './ledger';
import { buildStockBalance } from '../lib/stockReport';
import { isScheduleDue, describeSchedule } from '../lib/reportSchedule';
import {
  ReturnCondition, applyReturnStock, findSiteLocation, isScrapLoc, isUsedLoc, missingSiteLocationMessage,
  remainingLifespanDays, replacementDateFromRemaining,
} from './stockRouting';

export interface InUseCheckResult {
  inUse: boolean;
  reasons: string[];
}

export type ActionResult = { success: boolean; message?: string };

/** BD-I467: return the old item and issue the new one in one transaction. */
export interface ReplaceInput {
  issuanceId: string; // the active issuance being replaced
  condition: ReturnCondition; // Good -> Used (Reused); Damaged / Worn Out -> scrapped; Lost -> closed, no movement
  physicalReceiptConfirmed?: boolean; // Damaged / Worn Out need it
  serialIds?: string[]; // a tracked old item: the units handed back (default: all still held)
}

/** BD-I468: one line of a kit issue. A line belongs to one kit; the same item may appear under two kits. */
export interface KitLineInput {
  lineId: string;
  kitId: string;
  ppeItemId: string;
  qty: number;
  variantKey?: string;
  serialIds?: string[];
  held?: 'skip' | 'replace'; // the employee still holds this item
  replaceIssuanceId?: string; // with `replace`: which held issuance it replaces
  replaceCondition?: ReturnCondition;
  physicalReceiptConfirmed?: boolean;
  replaceSerialIds?: string[];
}

export interface KitNotIssued {
  lineId?: string;
  kitId: string;
  ppeItemId: string;
  reason: string;
}

/** G2: Admin override reason must be at least this long (PPE-002). */
export const OVERRIDE_REASON_MIN = 10;

/** PPE-051: one word, letters, digits, dash or underscore. */
export const UNIT_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Entity collections that support Trash Bin (G10). */
export type TrashableCollection = 'ppeItems' | 'locations' | 'attributes' | 'itemGroups' | 'kits' | 'units';

const isScrapLocation = (l?: Location) => !!l && (l.stockCondition === 'Scrap' || l.locationType === 'Scrap');

/** Stock OUT reasons (PPE-026) that destroy a serial unit rather than write it off. */
const SCRAP_REASONS = ['Physical Damage', 'Expired Disposal', 'Damaged', 'Damaged in Store', 'Expired'];
const isQuarantineReason = (r?: string) => !!r && r.toLowerCase().startsWith('quarantin');

export interface AppState {
  currentUser: Employee;
  setCurrentUser: (user: Employee) => void;
  
  jobPositions: JobPosition[];
  locations: Location[];
  attributes: Attribute[];
  itemGroups: ItemGroup[];
  ppeItems: PPEItem[];
  kits: Kit[];
  employees: Employee[];
  stockBalances: StockBalance[];
  stockAdjustments: StockAdjustment[];
  stockMovements: StockMovement[];
  issuances: Issuance[];
  issuanceReturns: IssuanceReturn[];
  scrapEntries: ScrapEntry[];
  expirySettings: ModuleSettings;
  moduleSettings: ModuleSettings;
  openingBalances: OpeningBalance[];
  batches: Batch[];
  auditLogs: AuditLog[];
  units: UnitOfMeasure[];
  serialUnits: SerialUnit[];
  serialEvents: SerialEvent[];
  notifications: AppNotification[];
  /** Stock ledger: one line per approved or applied stock change (Stock Balance report, as-of date, Stock Card). */
  ledger: LedgerLine[];
  savedViews: SavedReportView[];
  reportSchedules: ReportSchedule[];
  /** Low-stock pairs (item|location) already notified: one message per downward crossing (BD-I466). */
  lowStockFlags: Record<string, true>;
  systemFlags: SystemFlags;

  // In-app notifications (BD-I466, BD-I473, BD-I470): they replace email and the nightly job, which need a backend.
  runNotificationChecks: () => { created: number };
  notificationsFor: (user?: Employee) => AppNotification[];
  markNotificationsRead: (ids: string[]) => void;

  // Saved Stock Balance views and their schedules (Stock Report story 4)
  saveReportView: (name: string, filters: ReportFilters, ownerId: string) => SavedReportView;
  deleteReportView: (id: string) => void;
  saveReportSchedule: (s: Omit<ReportSchedule, 'id' | 'createdAt' | 'lastRunAt'> & { id?: string }) => ActionResult & { id?: string };
  setSchedulePaused: (id: string, paused: boolean) => void;
  deleteReportSchedule: (id: string) => void;
  /** Runs the schedules that are due. Each recipient gets a copy that follows their own permissions and locations. */
  runReportSchedules: (now?: Date, force?: string) => { sent: number };

  // Units of Measure (Epic 11)
  unitUsage: (unitId: string) => { itemIds: string[]; itemCount: number; trashedItemCount: number };
  runDefaultUnitSeed: () => { created: string[] };
  getUnitSymbol: (ppeItemId?: string) => string;

  // Serial Numbers (Epic 12)
  describeSerialLocation: (unit: SerialUnit) => string;
  validateNewSerials: (ppeItemId: string, serials: string[]) => SerialEntryError[];
  inStockSerials: (ppeItemId: string, locationId: string, batchNumber?: string) => SerialUnit[];
  visibleSerialUnits: (user?: Employee) => SerialUnit[];

  // G1 Audit Logger
  recordAudit: (params: {
    action: string;
    objectType: string;
    objectReference: string;
    before?: any;
    after?: any;
    details?: string;
    reason?: string;
    performedBy?: string;
  }) => void;

  // G2 In-Use Protection Engine
  checkInUse: (entityName: 'ppeItems' | 'locations' | 'attributes' | 'itemGroups' | 'kits', id: string) => InUseCheckResult;
  itemHasTransactions: (itemId: string) => boolean;
  locationHasStock: (locationId: string) => boolean;
  saveEntity: <T extends BaseEntity>(entityName: keyof AppState, entity: T, reason?: string) => ActionResult;
  softDeleteEntity: (entityName: keyof AppState, id: string, overrideReason?: string) => ActionResult;
  toggleEntityActive: (entityName: keyof AppState, id: string, active: boolean, overrideReason?: string) => ActionResult;
  restoreEntity: (entityName: keyof AppState, id: string, newCode?: string) => ActionResult & { codeTaken?: boolean };
  purgeEntity: (entityName: keyof AppState, id: string) => ActionResult;
  purgeEligibleTrash: () => { purgedCount: number };

  // Stock & Opening Balance
  /** `applied` is true when a Goods Receipt without a Risk Category III line was posted straight away. */
  saveOpeningBalance: (ob: OpeningBalance) => ActionResult & { applied?: boolean };
  approveOpeningBalance: (id: string, approverId: string) => ActionResult;
  rejectOpeningBalance: (id: string, reason: string) => void;
  cancelOpeningBalance: (id: string, byId: string) => ActionResult;
  cloneOpeningBalance: (id: string, byId: string) => ActionResult & { id?: string };
  closeOpeningBalance: (locationId: string, byId: string) => void;

  // Stock Adjustments & Movements
  adjustStock: (adjustment: any) => { success: boolean; message?: string; id?: string };
  reviewAdjustment: (id: string, status: 'approved' | 'rejected', reviewerId: string, reason?: string) => ActionResult;
  transferStock: (ppeItemId: string, fromLocationId: string, toLocationId: string, batchNumber: string, quantity: number, byId: string, serialIds?: string[]) => ActionResult;
  
  // G9 Quarantine Management
  quarantineBatch: (batchId: string, quantity: number, reason: string, byId: string) => void;
  releaseQuarantineBatch: (batchId: string, quantity: number, byId: string) => void;

  // Issuances & Kits
  calculateLifespanDate: (item: PPEItem, startDate?: Date) => string;
  validateGenderMatch: (employeeId: string, ppeItemId: string, variantValueId?: string) => { valid: boolean; reason?: string };
  activeHoldings: (employeeId: string, ppeItemId: string) => Issuance[];
  issueItem: (issuance: Omit<Issuance, 'id' | 'status'> & { replace?: ReplaceInput }) => { success: boolean; id: string; message?: string };
  issueKit: (data: {
    employeeId: string;
    kitId?: string; // single-kit shortcut: expands to that kit's lines x quantity
    locationId: string;
    quantity: number;
    itemVariants?: Record<string, string>;
    selectedItemIds?: string[];
    itemSerials?: Record<string, string[]>; // PPE-058: serial unit ids per tracked kit item
    lines?: KitLineInput[]; // BD-I468: explicit lines of one or more kits (overrides kitId)
    storeKeeperSignature?: string;
    receiverSignature?: string;
    issuedBy: string;
  }) => { success: boolean; issuanceIds: string[]; notIssued: KitNotIssued[]; groupId: string; message?: string };

  // Loans (PPE-036, PPE-037, PPE-041, BD-I470, BD-I471)
  issueLoan: (data: {
    holderName: string;
    holderType: string;
    companyName?: string;
    contactNumber?: string;
    nationalId?: string;
    hostEmployeeId?: string;
    locationId: string;
    expectedReturnDate: string;
    items: { ppeItemId: string; quantity: number; batchNumber?: string; serialIds?: string[]; locationId?: string }[]; // line location defaults to the loan location (BD-I470)
    storeKeeperSignature?: string;
    receiverSignature?: string;
    issuedBy: string;
  }) => { success: boolean; reference: string; id?: string; message?: string };
  returnLoan: (data: {
    loanId: string;
    returnedLines: { lineId: string; quantity: number; condition: ReturnCondition; serialIds?: string[] }[];
    storeKeeperSignature?: string;
    receiverSignature?: string;
    returnedBy: string;
  }) => { success: boolean; message?: string };

  // Returns & Scrap
  returnItem: (
    issuanceId: string, 
    condition: 'good' | 'damaged' | 'worn_out' | 'lost', 
    physicalReceiptConfirmed: boolean, 
    returnedBy: string,
    options?: {
      quantity?: number;
      storeKeeperSignature?: string;
      employeeSignature?: string;
      serialIds?: string[]; // PPE-058: returned serial units of a tracked item
    }
  ) => ActionResult;
  reverseScrap: (id: string, reason: string, reversedBy: string) => void;

  // Employee Lifecycle & Tracking (PPE-042, PPE-043, G12)
  setEmployeeStatus: (employeeId: string, status: 'Active' | 'Terminated' | 'Transferred' | 'Inactive', byId: string) => void;

  // Historical Import (PPE-044)
  importHistoricalIssuances: (imported: Partial<Issuance>[], byId: string) => { count: number };

  // Module Settings (PPE-050)
  updateModuleSettings: (settings: Partial<ModuleSettings>) => void;
  updateExpirySettings: (settings: ModuleSettings) => void;
}

/** PPE-057: every tracked line of an opening balance needs valid, unique serials (across all its lines too). */
function validateOpeningBalanceSerials(state: AppState, ob: OpeningBalance): string | null {
  const byItem = new Map<string, string[]>();
  for (const line of ob.lines) {
    const item = state.ppeItems.find(p => p.id === line.ppeItemId);
    if (!item?.serialTracked) continue;
    const serials = line.serialNumbers || [];
    if (serials.length === 0) return `${item.itemCode} is serial tracked: enter one serial number per unit.`;
    byItem.set(item.id, [...(byItem.get(item.id) || []), ...serials]);
  }
  for (const [itemId, serials] of byItem) {
    const errors = state.validateNewSerials(itemId, serials);
    if (errors.length > 0) return errors[0].message;
  }
  return null;
}

/** The variant label of a receipt line: the chosen attribute values, in the order of the Item Group. */
export function receiptVariantKey(state: Pick<AppState, 'ppeItems' | 'itemGroups' | 'attributes'>, line: { ppeItemId: string; attributes?: Record<string, string> }): string {
  const item = state.ppeItems.find(p => p.id === line.ppeItemId);
  const group = state.itemGroups.find(g => g.id === item?.itemGroupId);
  return (group?.attributeIds || [])
    .map(aid => state.attributes.find(a => a.id === aid)?.values.find(v => v.id === line.attributes?.[aid])?.value)
    .filter(Boolean)
    .join(' / ');
}

/** BD-I515: Opening Balance location status. Done = an approved one (or the lock), In Progress = Draft or Pending, else Open. */
export function locationObStatus(state: Pick<AppState, 'openingBalances' | 'locations'>, locationId: string, exceptId?: string): 'Open' | 'In Progress' | 'Done' {
  const obs = state.openingBalances.filter(o => o.locationId === locationId && (o.receiptType || 'Opening Balance') === 'Opening Balance' && o.id !== exceptId);
  if (obs.some(o => o.status === 'Approved') || state.locations.find(l => l.id === locationId)?.openingBalanceClosed) return 'Done';
  if (obs.some(o => o.status === 'Draft' || o.status === 'Pending Approval')) return 'In Progress';
  return 'Open';
}

/**
 * BD-I515 / BD-I520: the line rules shared by Opening Balance and Goods Receipt. A line is rejected when the item is unknown,
 * inactive or not linked to the location, an Item Group attribute is missing or has a value outside the group, an attribute
 * of another group is filled, batch / expiry / quantity are missing, the line is a duplicate, or the batch already exists
 * (use Stock IN, BD-I516). An expiry before the receipt date is a warning the user confirms (`pastExpiryConfirmed`).
 * Returns the first problem found, or null.
 */
export function validateReceiptLines(state: AppState, ob: OpeningBalance): string | null {
  const seen = new Set<string>();
  for (const line of ob.lines) {
    const err = validateReceiptLine(state, ob, line, seen);
    if (err) return err;
  }
  return null;
}

/** One line of the rules above. seen collects item|variant|batch keys so duplicates are found across lines. */
export function validateReceiptLine(state: AppState, ob: Pick<OpeningBalance, 'locationId' | 'referenceDate' | 'pastExpiryConfirmed'>, line: OpeningBalanceLine, seen: Set<string>): string | null {
  {
    const item = state.ppeItems.find(p => p.id === line.ppeItemId);
    if (!item || !item.active || item.deletedAt) return `${item?.itemCode || line.ppeItemId || 'Item'}: unknown or inactive item.`;
    const code = item.itemCode;
    if (!item.locationIds.includes(ob.locationId)) return `${code}: not linked to this location.`;

    const group = state.itemGroups.find(g => g.id === item.itemGroupId);
    const required = group?.attributeIds || [];
    const given = Object.entries(line.attributes || {}).filter(([, v]) => v);
    for (const [aid] of given) {
      if (!required.includes(aid)) return `${code}: ${state.attributes.find(a => a.id === aid)?.name || aid} is not an attribute of its Item Group.`;
    }
    for (const aid of required) {
      const attr = state.attributes.find(a => a.id === aid);
      const val = line.attributes?.[aid];
      if (!val) return `${code}: ${attr?.name || aid} is required.`;
      if (!attr?.values.some(v => v.id === val)) return `${code}: the ${attr?.name || aid} value is not one of the allowed values.`;
    }

    if (!line.batchNumber?.trim()) return `${code}: batch number is required.`;
    if (!line.expiryDate) return `${code}: expiry date is required.`;
    if (item.serialTracked) {
      if (!(line.serialNumbers || []).length) return `${code} is serial tracked: enter one serial number per unit.`;
    } else if (!(line.quantity > 0)) return `${code}: quantity must be above zero.`;
    if (!ob.pastExpiryConfirmed && ob.referenceDate && new Date(line.expiryDate) < new Date(ob.referenceDate)) {
      return `${code}: expiry ${line.expiryDate} is before the receipt date. Confirm to continue.`;
    }

    const key = `${line.ppeItemId}|${receiptVariantKey(state, line)}|${line.batchNumber}`;
    if (seen.has(key)) return `${code}: item, variant and batch ${line.batchNumber} appear twice on this document.`;
    seen.add(key);
    if (state.batches.some(b => b.batchNumber === line.batchNumber && b.ppeItemId === line.ppeItemId && b.locationId === ob.locationId)) {
      return `${code}: batch ${line.batchNumber} already exists at this location. Use Stock IN to add to an existing batch (BD-I516).`;
    }
  }
  return null;
}
/** Decrease batch availability by one per serial, grouped by the serial's batch. */
function deductSerialBatches(batches: Batch[], units: SerialUnit[], locationId: string): Batch[] {
  const next = [...batches];
  const counts = new Map<string, number>();
  for (const u of units) if (u.batchNumber) counts.set(u.batchNumber, (counts.get(u.batchNumber) || 0) + 1);
  for (const [batchNumber, n] of counts) {
    const idx = next.findIndex(b => b.batchNumber === batchNumber && b.ppeItemId === units[0].ppeItemId && b.locationId === locationId);
    if (idx >= 0) {
      const avail = Math.max(0, next[idx].availableQty - n);
      next[idx] = { ...next[idx], availableQty: avail, status: avail <= 0 ? 'Depleted' : 'Active' };
    }
  }
  return next;
}

/**
 * PPE-058 Stock OUT: the picked units take the reason's status. Routed to a Scrap location or a
 * damage / disposal reason means Scrapped; any other reason means Written off.
 */
function stockOutMove(adjustment: any, ppeItemId: string, serialIds: string[]): MoveParams {
  // BD-I517 Disposed: units already Scrapped at a Scrap location leave for good.
  if (adjustment.reasonCategory === 'Disposed') {
    return {
      ppeItemId, serialIds,
      expect: { status: 'Scrapped', locationId: adjustment.locationId },
      to: { status: 'Written off' },
      eventTypes: ['Write off'],
      userId: adjustment.submittedBy,
      reference: adjustment.reference,
      note: `Disposed: ${adjustment.reason}`,
    };
  }
  const scrapped = !!adjustment.destinationLocationId || SCRAP_REASONS.includes(adjustment.reasonCategory);
  return {
    ppeItemId,
    serialIds,
    expect: { status: 'In Stock', locationId: adjustment.locationId },
    to: { status: scrapped ? 'Scrapped' : 'Written off', locationId: adjustment.destinationLocationId || undefined },
    eventTypes: [scrapped ? 'Scrap' : 'Write off'],
    userId: adjustment.submittedBy,
    reference: adjustment.reference,
    note: `${adjustment.reasonCategory}: ${adjustment.reason}`,
  };
}

/**
 * PPE-037 / PPE-038: where a returned serial goes. Good goes back In Stock (the Used location),
 * Damaged or Worn out is scrapped automatically, Lost (or damage not physically received) is written off.
 */
function serialReturnTarget(
  condition: 'good' | 'damaged' | 'worn_out' | 'lost',
  usedLocationId: string,
  scrapLocationId: string,
  physicallyReceived = true,
  remainingDays?: number
): { to: MoveParams['to']; extraEvents: MoveParams['eventTypes'] } {
  // Good: the same unit comes back In Stock at the Used location and keeps the life it had left (BD-I472).
  if (condition === 'good') return { to: { status: 'In Stock', locationId: usedLocationId, remainingLifespanDays: remainingDays }, extraEvents: [] };
  if ((condition === 'damaged' || condition === 'worn_out') && physicallyReceived) {
    return { to: { status: 'Scrapped', locationId: scrapLocationId }, extraEvents: ['Scrap'] };
  }
  return { to: { status: 'Written off' }, extraEvents: ['Write off'] };
}

/**
 * BD-I518: a physical count of an existing batch. It always waits for approval, whatever the Risk Category.
 * System quantity is the batch on hand (available + quarantined) when the count is entered.
 */
function submitStockCount(
  get: () => AppState,
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  adj: any
): { success: boolean; message?: string; id?: string } {
  const state = get();
  const fail = (message: string) => ({ success: false, message });
  const loc = state.locations.find(l => l.id === adj.locationId);
  if (!loc || isScrapLoc(loc)) return fail('Pick one of your New or Used locations (not Scrap).');
  const item = state.ppeItems.find(p => p.id === adj.ppeItemId);
  const batch = state.batches.find(b => b.batchNumber === adj.batchNumber && b.ppeItemId === adj.ppeItemId && b.locationId === adj.locationId);
  if (!item || !batch) return fail('A count adjusts an existing batch at the location.');
  const systemQty = batch.availableQty + (batch.quarantinedQty || 0);
  const counted = Number(adj.countedQty);
  if (!Number.isInteger(counted) || counted < 0) return fail('Counted quantity must be zero or more.');
  const delta = counted - systemQty;
  if (delta === 0) return fail('Counted equals System: nothing to adjust.');
  if ((adj.reason || '').trim().length < 10) return fail('Reason detail must be at least 10 characters.');

  let extra: Record<string, unknown> = {};
  if (item.serialTracked) {
    // Pick the exact serials to add or remove (BD-I513).
    if (delta > 0) {
      const serials: string[] = adj.serialNumbers || [];
      if (serials.length !== delta) return fail(`${item.itemCode}: enter ${delta} new serial number(s), one per unit.`);
      const errs = state.validateNewSerials(item.id, serials);
      if (errs.length > 0) return fail(errs[0].message);
      extra = { serialNumbers: serials };
    } else {
      const ids: string[] = adj.serialIds || [];
      if (ids.length !== -delta) return fail(`${item.itemCode}: pick ${-delta} serial number(s) to remove.`);
      for (const sid of ids) {
        const u = state.serialUnits.find(s => s.id === sid);
        if (!u || u.ppeItemId !== item.id || u.status !== 'In Stock' || u.locationId !== loc.id) return fail(`${u?.serial || sid} is not In Stock at this location.`);
      }
      extra = { serialIds: ids };
    }
  }

  const id = generateId();
  const record: StockAdjustment = {
    ...adj, ...extra, id, type: 'COUNT', status: 'pending', reasonCategory: 'Stock Count',
    systemQty, countedQty: counted, quantityDelta: delta, unitCost: batch.costPerUnit, createdAt: new Date().toISOString(),
  };
  set(s => ({ stockAdjustments: [record, ...s.stockAdjustments] }));
  get().recordAudit({
    action: 'STOCK_COUNT_SUBMITTED', objectType: 'StockAdjustment', objectReference: record.reference,
    after: record, performedBy: adj.submittedBy, reason: adj.reason,
  });
  return { success: true, id };
}

/** Approve or reject a pending count (BD-I518). Approval sets the batch to the counted quantity and stores the variance. */
function reviewStockCount(
  get: () => AppState,
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void,
  adj: StockAdjustment, status: 'approved' | 'rejected', reviewerId: string, reason?: string
): ActionResult {
  const state = get();
  const now = new Date().toISOString();
  const mark = (s: AppState) => s.stockAdjustments.map(a => a.id === adj.id ? { ...a, status, reviewedBy: reviewerId, reviewedAt: now, reviewReason: reason } : a);

  if (status === 'rejected') {
    if ((reason || '').trim().length < 10) return { success: false, message: 'Give a reason of at least 10 characters to reject a count.' };
    set(s => ({ stockAdjustments: mark(s) }));
    get().recordAudit({ action: 'STOCK_COUNT_REJECTED', objectType: 'StockAdjustment', objectReference: adj.reference, performedBy: reviewerId, reason });
    return { success: true };
  }

  const item = state.ppeItems.find(p => p.id === adj.ppeItemId);
  const bIdx = state.batches.findIndex(b => b.batchNumber === adj.batchNumber && b.ppeItemId === adj.ppeItemId && b.locationId === adj.locationId);
  if (!item || bIdx < 0) return { success: false, message: 'The batch no longer exists. Reject this count and submit a new one.' };
  const batch = state.batches[bIdx];
  if (batch.availableQty + (batch.quarantinedQty || 0) !== adj.systemQty) {
    return { success: false, message: 'Stock moved while this count was pending. Re-count required: reject it and submit a new count.' };
  }
  const delta = adj.quantityDelta;

  let serialUnits = state.serialUnits;
  let serialEvents = state.serialEvents;
  if (item.serialTracked) {
    if (delta > 0) {
      const res = registerSerialUnits(serialUnits, serialEvents, {
        ppeItemId: item.id, serials: adj.serialNumbers || [], locationId: adj.locationId, batchNumber: adj.batchNumber, userId: reviewerId, reference: adj.reference,
      }, state.describeSerialLocation);
      if (!res.ok) return { success: false, message: res.errors[0].message };
      serialUnits = res.serialUnits; serialEvents = res.serialEvents;
    } else {
      const res = moveSerialUnits(serialUnits, serialEvents, {
        ppeItemId: item.id, serialIds: adj.serialIds || [], expect: { status: 'In Stock', locationId: adj.locationId },
        to: { status: 'Written off' }, eventTypes: ['Write off'], userId: reviewerId, reference: adj.reference, note: `Count variance: ${adj.reason}`,
      }, state.describeSerialLocation);
      if (!res.ok) return { success: false, message: res.message };
      serialUnits = res.serialUnits; serialEvents = res.serialEvents;
    }
  }

  const batches = [...state.batches];
  const newAvail = Math.max(0, batch.availableQty + delta);
  batches[bIdx] = { ...batch, availableQty: newAvail, quantity: delta > 0 ? batch.quantity + delta : batch.quantity, status: newAvail <= 0 && !(batch.quarantinedQty) ? 'Depleted' : 'Active' };
  set(s => ({
    stockAdjustments: mark(s),
    batches,
    ledger: [...s.ledger, ...ledgerLines([{ date: now, docDate: adj.createdAt, docType: 'Adjustment', reference: adj.reference, documentId: adj.id, ppeItemId: adj.ppeItemId, locationId: adj.locationId, batchNumber: adj.batchNumber, variantKey: adj.variantKey, qty: delta, doneBy: adj.submittedBy, approvedBy: reviewerId }])],
    stockBalances: bumpBalance(s.stockBalances, adj.ppeItemId, adj.locationId, delta),
    stockMovements: [...s.stockMovements, {
      id: generateId(), type: 'adjustment', ppeItemId: adj.ppeItemId, locationId: adj.locationId, quantity: delta,
      reason: `Count variance: ${adj.reason}`, reference: adj.reference, approvedBy: reviewerId, createdBy: adj.submittedBy, createdAt: now,
    }],
    serialUnits, serialEvents,
  }));
  get().recordAudit({
    action: 'STOCK_COUNT_APPROVED', objectType: 'StockAdjustment', objectReference: adj.reference,
    details: `Batch ${adj.batchNumber}: system ${adj.systemQty}, counted ${adj.countedQty}, variance ${delta}`, performedBy: reviewerId,
  });
  return { success: true };
}

/** Ledger lines of a Stock IN / OUT once it is applied or approved. Quarantine changes no on-hand. */
function adjustmentLedger(adj: StockAdjustment, when: string, approvedBy?: string): LedgerInput[] {
  if (adj.reasonCategory === 'Quarantined' || adj.type === 'COUNT') return [];
  const base = { date: when, docDate: adj.createdAt, docType: (adj.type === 'IN' ? 'Stock IN' : 'Stock OUT') as 'Stock IN' | 'Stock OUT', reference: adj.reference, documentId: adj.id, ppeItemId: adj.ppeItemId, doneBy: adj.submittedBy, approvedBy };
  const out: LedgerInput[] = [{ ...base, locationId: adj.locationId, batchNumber: adj.reasonCategory === 'Disposed' ? '' : adj.batchNumber, variantKey: adj.variantKey, qty: adj.quantityDelta }];
  if (adj.destinationLocationId && adj.quantityDelta < 0) out.push({ ...base, locationId: adj.destinationLocationId, batchNumber: '', qty: -adj.quantityDelta }); // scrapped stock lands in the Scrap location
  return out;
}

/** Collections a multi-step operation changes, so it can be undone as one transaction. */
const SNAPSHOT_KEYS = [
  'stockBalances', 'batches', 'stockMovements', 'scrapEntries', 'issuances', 'issuanceReturns',
  'serialUnits', 'serialEvents', 'auditLogs', 'stockAdjustments', 'openingBalances', 'notifications', 'ledger',
] as const;
export type StoreSnapshot = Pick<AppState, typeof SNAPSHOT_KEYS[number]>;
function takeSnapshot(state: AppState): StoreSnapshot {
  const snap: Record<string, unknown> = {};
  for (const k of SNAPSHOT_KEYS) snap[k] = state[k];
  return snap as unknown as StoreSnapshot;
}

/**
 * Checks a new issue before anything changes (BD-I467, BD-I468): active item, stock at the location, the chosen batch.
 * Returns the reason it is blocked, or null. A serial-tracked item is checked by its serials instead.
 */
function validateIssue(state: AppState, data: Pick<Issuance, 'employeeId' | 'ppeItemId' | 'locationId' | 'quantity' | 'batchNumber' | 'variantKey'>): string | null {
  if (!data.ppeItemId) return null;
  const item = state.ppeItems.find(p => p.id === data.ppeItemId);
  if (!item || !item.active || item.deletedAt) return 'This item is inactive or removed and cannot be issued.';
  if (data.employeeId) {
    const gender = state.validateGenderMatch(data.employeeId, item.id, data.variantKey);
    if (!gender.valid) return gender.reason || 'Gender mismatch.';
  }
  if (item.serialTracked) return null;
  if (!(data.quantity > 0)) return 'Quantity must be above zero.';
  const bal = state.stockBalances.find(b => b.ppeItemId === item.id && b.locationId === data.locationId);
  const avail = bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0;
  if (avail < data.quantity) return `Insufficient available stock (Available: ${avail}, Requested: ${data.quantity}).`;
  if (data.batchNumber) {
    const batch = state.batches.find(b => b.batchNumber === data.batchNumber && b.ppeItemId === item.id && b.locationId === data.locationId);
    if (batch && batch.availableQty < data.quantity) return `Batch ${batch.batchNumber} has only ${batch.availableQty} available.`;
  }
  return null;
}

/** Days of life a loaned line still has: only reused stock carries a partial lifespan. */
function loanLineRemaining(line: LoanLineItem, batches: Batch[], locationId: string): number | undefined {
  if (!line.batchNumber) return undefined;
  const b = batches.find(x => x.batchNumber === line.batchNumber && x.ppeItemId === line.ppeItemId && x.locationId === locationId);
  return b?.isReused ? b.remainingLifespanDays : undefined;
}

/** Add (or subtract) quantity on a stock balance row, creating it when needed. */
function bumpBalance(balances: StockBalance[], ppeItemId: string, locationId: string, delta: number): StockBalance[] {
  const next = [...balances];
  const idx = next.findIndex(b => b.ppeItemId === ppeItemId && b.locationId === locationId);
  if (idx >= 0) next[idx] = { ...next[idx], quantityOnHand: Math.max(0, next[idx].quantityOnHand + delta) };
  else if (delta > 0) next.push({ id: generateId(), ppeItemId, locationId, quantityOnHand: delta, quarantinedOnHand: 0 });
  return next;
}

// PPE-056: default units are created once at setup, guarded by the one-time marker.
const initialUnitSeed = seedDefaultUnits(mockData.mockUnits, {}, '2026-08-01T08:00:00Z');

export const usePPEStore = create<AppState>((set, get) => ({
  currentUser: mockData.mockEmployees[0], // Admin by default
  setCurrentUser: (user) => set({ currentUser: user }),
  
  jobPositions: mockData.mockJobPositions,
  locations: mockData.mockLocations,
  attributes: mockData.mockAttributes,
  itemGroups: mockData.mockItemGroups,
  ppeItems: mockData.mockPPEItems,
  kits: mockData.mockKits,
  employees: mockData.mockEmployees,
  stockBalances: mockData.mockStockBalances,
  stockAdjustments: mockData.mockStockAdjustments,
  stockMovements: [],
  issuances: mockData.mockIssuances,
  issuanceReturns: mockData.mockIssuanceReturns,
  scrapEntries: mockData.mockScrapEntries,
  expirySettings: mockData.mockExpirySettings,
  moduleSettings: mockData.mockExpirySettings,
  openingBalances: mockData.mockOpeningBalances,
  batches: mockData.mockBatches,
  auditLogs: mockData.mockAuditLogs,
  units: initialUnitSeed.units,
  serialUnits: mockData.mockSerialUnits,
  serialEvents: mockData.mockSerialEvents,
  notifications: [],
  ledger: seedLedger(mockData.mockStockBalances, mockData.mockBatches),
  savedViews: [],
  reportSchedules: [],
  lowStockFlags: {},
  systemFlags: initialUnitSeed.flags,

  // ---------------------------------------------------------------------------
  // Units of Measure (Epic 11)
  // ---------------------------------------------------------------------------
  unitUsage: (unitId) => {
    const users = get().ppeItems.filter(p => p.unitId === unitId);
    return {
      itemIds: users.filter(p => !p.deletedAt).map(p => p.id),
      itemCount: users.filter(p => !p.deletedAt).length, // PPE-053: active + inactive, excludes trashed
      trashedItemCount: users.filter(p => !!p.deletedAt).length,
    };
  },

  runDefaultUnitSeed: () => {
    const state = get();
    const res = seedDefaultUnits(state.units, state.systemFlags);
    if (res.created.length === 0 && state.systemFlags.defaultUnitsSeeded) return { created: [] };
    set({ units: res.units, systemFlags: res.flags });
    if (res.created.length > 0) {
      get().recordAudit({
        action: 'CREATE',
        objectType: 'units',
        objectReference: res.created.join(', '),
        details: `Default units seeded: ${res.created.join(', ')}`,
        performedBy: 'system',
      });
    }
    return { created: res.created };
  },

  getUnitSymbol: (ppeItemId) => {
    const state = get();
    const item = state.ppeItems.find(p => p.id === ppeItemId);
    return state.units.find(u => u.id === item?.unitId)?.symbol || '';
  },

  // ---------------------------------------------------------------------------
  // Serial Numbers (Epic 12)
  // ---------------------------------------------------------------------------
  describeSerialLocation: (unit) => {
    const state = get();
    const locName = (id?: string) => state.locations.find(l => l.id === id)?.name || id || '-';
    switch (unit.status) {
      case 'In Stock': return `In Stock at ${locName(unit.locationId)}`;
      case 'Issued': {
        const emp = state.employees.find(e => e.id === unit.holderEmployeeId);
        return `Issued to ${emp ? `${emp.name} (${emp.employeeCode})` : unit.holderEmployeeId || 'an employee'}`;
      }
      case 'On Loan': return `On Loan to ${unit.holderName || 'a borrower'}`;
      case 'Scrapped': return unit.locationId ? `Scrapped at ${locName(unit.locationId)}` : 'Scrapped';
      case 'Written off': return 'Written off';
    }
  },

  validateNewSerials: (ppeItemId, serials) => {
    const state = get();
    const byItem = new Map(state.serialUnits.filter(u => u.ppeItemId === ppeItemId).map(u => [u.serial, u]));
    return validateSerialEntry(serials, s => {
      const u = byItem.get(s);
      return u ? state.describeSerialLocation(u) : null;
    });
  },

  inStockSerials: (ppeItemId, locationId, batchNumber) =>
    get().serialUnits
      .filter(u => u.ppeItemId === ppeItemId && u.status === 'In Stock' && u.locationId === locationId && (!batchNumber || u.batchNumber === batchNumber))
      .sort((a, b) => a.serial.localeCompare(b.serial)),

  // PPE-059 / PPE-023: Store Keepers see only serials at (or last at) their assigned locations.
  visibleSerialUnits: (user) => {
    const state = get();
    const u = user || state.currentUser;
    if (u.role === 'Admin' || u.role === 'HSE Supervisor') return state.serialUnits;
    if (u.role === 'Store Keeper') {
      const mine = new Set(state.locations.filter(l => l.assignedStoreKeeperIds?.includes(u.id)).map(l => l.id));
      return state.serialUnits.filter(s => mine.has(s.locationId || s.lastLocationId));
    }
    return [];
  },

  // G1 Immutable Audit Trail
  recordAudit: ({ action, objectType, objectReference, before, after, details, reason, performedBy }) => {
    const user = performedBy || get().currentUser.id;
    const emp = get().employees.find(e => e.id === user);
    const newLog: AuditLog = {
      id: generateId(),
      entityType: objectType as any,
      entityId: objectReference,
      action,
      details: details || (reason ? `${action} - ${reason}` : action),
      performedBy: user,
      user: emp ? `${emp.name} (${emp.role})` : user,
      objectType,
      objectReference,
      before: before ? JSON.parse(JSON.stringify(before)) : undefined,
      after: after ? JSON.parse(JSON.stringify(after)) : undefined,
      reason,
      timestamp: new Date().toISOString()
    };
    set((state) => ({ auditLogs: [newLog, ...state.auditLogs] }));
  },

  itemHasTransactions: (itemId: string) => {
    const state = get();
    const hasIssuances = state.issuances.some(i => i.ppeItemId === itemId || (i.lines && i.lines.some(l => l.ppeItemId === itemId)));
    const hasAdjustments = state.stockAdjustments.some(a => a.ppeItemId === itemId);
    const hasMovements = state.stockMovements.some(m => m.ppeItemId === itemId);
    const hasBatches = state.batches.some(b => b.ppeItemId === itemId);
    // Opening balance lines count once submitted (a Draft is not a transaction yet).
    const hasOpeningBalance = state.openingBalances.some(o => o.status !== 'Draft' && o.status !== 'Rejected' && o.lines.some(l => l.ppeItemId === itemId));
    const hasSerials = state.serialUnits.some(u => u.ppeItemId === itemId);
    const hasScrap = state.scrapEntries.some(s => s.ppeItemId === itemId);
    return hasIssuances || hasAdjustments || hasMovements || hasBatches || hasOpeningBalance || hasSerials || hasScrap;
  },

  locationHasStock: (locationId: string) => {
    const state = get();
    return state.stockBalances.some(b => b.locationId === locationId && b.quantityOnHand > 0);
  },

  // G2 In-Use Protection Engine
  checkInUse: (entityName, id) => {
    const state = get();
    const reasons: string[] = [];

    if (entityName === 'ppeItems') {
      const activeHoldings = state.issuances.filter(i => (i.ppeItemId === id || (i.lines && i.lines.some(l => l.ppeItemId === id))) && i.status === 'issued');
      if (activeHoldings.length > 0) {
        reasons.push(`Currently held by ${activeHoldings.length} employee(s) or active loan(s).`);
      }
      const positiveStock = state.stockBalances.filter(b => b.ppeItemId === id && b.quantityOnHand > 0);
      if (positiveStock.length > 0) {
        const totalStock = positiveStock.reduce((acc, curr) => acc + curr.quantityOnHand, 0);
        reasons.push(`Positive stock balance exists (${totalStock} units on hand across locations).`);
      }
      const attachedKits = state.kits.filter(k => k.active && !k.deletedAt && k.items.some(ki => ki.ppeItemId === id));
      if (attachedKits.length > 0) {
        reasons.push(`Included in ${attachedKits.length} active kit(s).`);
      }
    } else if (entityName === 'locations') {
      const loc = state.locations.find(l => l.id === id);
      const isScrap = loc?.stockCondition === 'Scrap' || loc?.locationType === 'Scrap';
      if (loc && !isScrap) {
        const positiveStock = state.stockBalances.filter(b => b.locationId === id && b.quantityOnHand > 0);
        if (positiveStock.length > 0) {
          reasons.push(`Location holds active stock balance (${positiveStock.length} items with positive quantity). Hard block: stock must be moved first.`);
        }
      }
      const openLoans = state.issuances.filter(i => i.locationId === id && (i.isLoan || !!i.expectedReturnDate) && i.status !== 'returned');
      if (openLoans.length > 0) {
        reasons.push(`Location has ${openLoans.length} open loan(s) that must be closed first.`);
      }
      const soleLocationItems = state.ppeItems.filter(p => p.active && !p.deletedAt && p.locationIds.length === 1 && p.locationIds[0] === id);
      if (soleLocationItems.length > 0) {
        reasons.push(`Location is the only storage location for ${soleLocationItems.length} active item(s).`);
      }
    } else if (entityName === 'attributes') {
      const linkedGroups = state.itemGroups.filter(g => g.active && !g.deletedAt && g.attributeIds.includes(id));
      if (linkedGroups.length > 0) {
        reasons.push(`Assigned to ${linkedGroups.length} active item group(s).`);
      }
      const usedByItems = state.ppeItems.filter(p => p.active && !p.deletedAt && p.variantAttributeValueIds?.length);
      if (usedByItems.length > 0) {
        const attr = state.attributes.find(a => a.id === id);
        const valIds = attr?.values.map(v => v.id) || [];
        const itemsWithAttr = usedByItems.filter(p => p.variantAttributeValueIds?.some(v => valIds.includes(v)));
        if (itemsWithAttr.length > 0) {
          reasons.push(`Values are referenced by ${itemsWithAttr.length} active item(s).`);
        }
      }
    } else if (entityName === 'itemGroups') {
      const activeItems = state.ppeItems.filter(p => p.active && !p.deletedAt && p.itemGroupId === id);
      if (activeItems.length > 0) {
        reasons.push(`Associated with ${activeItems.length} active PPE item(s).`);
      }
    } else if (entityName === 'kits') {
      const activeKitIssuances = state.issuances.filter(i => i.kitId === id && i.status === 'issued');
      if (activeKitIssuances.length > 0) {
        reasons.push(`Currently referenced by active issuances.`);
      }
      // PPE-029: sole active kit of a position with recent issuances in last 90 days
      const kit = state.kits.find(k => k.id === id);
      if (kit) {
        const otherActiveKits = state.kits.filter(k => k.id !== id && k.jobPositionId === kit.jobPositionId && k.active && !k.deletedAt);
        if (otherActiveKits.length === 0) {
          const recentThreshold = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
          const hasRecent = state.issuances.some(i => i.kitId === id && new Date(i.issueDate) >= recentThreshold);
          if (hasRecent) {
            reasons.push(`Sole active kit for position with issuances in the last 90 days.`);
          }
        }
      }
    }

    return {
      inUse: reasons.length > 0,
      reasons
    };
  },

  saveEntity: (entityName, entity, reason) => {
    const state = get();
    const list = state[entityName] as any[];
    const existingIdx = list.findIndex(e => e.id === entity.id);
    const isNew = existingIdx < 0;
    const before = !isNew ? list[existingIdx] : undefined;
    let entityToSave: any = { ...entity, id: entity.id || generateId() };

    // Epic 11: Units of Measure (PPE-051, PPE-052)
    if (entityName === 'units') {
      const u = entityToSave as UnitOfMeasure;
      const now = new Date().toISOString();
      const code = String(u.code ?? '').trim();
      if (isNew) {
        if (!code) return { success: false, message: 'Code is required.' };
        if (!UNIT_CODE_PATTERN.test(code)) return { success: false, message: 'Code must be one word (letters, digits, dash or underscore).' };
        // Trashed units still count for uniqueness; upper and lower case count as the same.
        if (state.units.some(x => x.code.toUpperCase() === code.toUpperCase())) {
          return { success: false, message: `Code ${code.toUpperCase()} already exists (including units in the Trash Bin).` };
        }
      } else if (code.toUpperCase() !== String(before.code).toUpperCase()) {
        return { success: false, message: 'Code cannot change after saving.' };
      }
      if (!String(u.name ?? '').trim()) return { success: false, message: 'Name is required.' };
      if (!String(u.symbol ?? '').trim()) return { success: false, message: 'Symbol is required.' };
      if (!isNew && before.active && u.active === false) {
        const usage = state.unitUsage(u.id);
        const total = usage.itemCount + usage.trashedItemCount;
        if (total > 0) return { success: false, message: `Cannot deactivate: ${total} item(s) use this unit (including items in the Trash Bin). There is no override.` };
      }
      entityToSave = {
        ...u,
        code: isNew ? code.toUpperCase() : before.code,
        name: u.name.trim(),
        symbol: u.symbol.trim(),
        active: u.active !== false,
        deletedAt: isNew ? null : before.deletedAt,
        createdAt: isNew ? now : before.createdAt,
        createdBy: isNew ? state.currentUser.id : before.createdBy,
        updatedAt: isNew ? undefined : now,
        updatedBy: isNew ? undefined : state.currentUser.id,
      };
    }

    // PPE-001 / PPE-002: unit reference and first-transaction locks
    if (entityName === 'ppeItems') {
      const item = entityToSave as PPEItem;
      const unit = state.units.find(x => x.id === item.unitId);
      if (!unit || unit.deletedAt) return { success: false, message: 'Unit of Measure is required.' };
      if (!unit.active && (isNew || before.unitId !== item.unitId)) {
        return { success: false, message: `Unit ${unit.code} is inactive. Pick an active unit.` };
      }
      entityToSave = { ...item, serialTracked: !!item.serialTracked };
      if (!isNew && state.itemHasTransactions(item.id)) {
        if (item.itemCode !== before.itemCode) {
          return { success: false, message: 'Item Code is locked after the item\'s first transaction.' };
        }
        if (!!item.serialTracked !== !!before.serialTracked) {
          return { success: false, message: 'Serial Number tracked is locked after the item\'s first transaction.' };
        }
      }
    }

    set((s) => {
      if (isNew) {
        return { [entityName]: [...(s[entityName] as any[]), entityToSave] } as Partial<AppState>;
      } else {
        const newList = [...(s[entityName] as any[])];
        newList[existingIdx] = entityToSave;
        return { [entityName]: newList } as Partial<AppState>;
      }
    });

    get().recordAudit({
      action: isNew ? 'CREATE' : 'UPDATE',
      objectType: String(entityName),
      objectReference: entityToSave.code || entityToSave.itemCode || entityToSave.id,
      before,
      after: entityToSave,
      reason
    });
    return { success: true };
  },

  softDeleteEntity: (entityName, id, overrideReason) => {
    const state = get();
    const currentUser = state.currentUser;

    // PPE-055: a unit used by any item (trashed included) cannot be trashed. No override.
    if (entityName === 'units') {
      const usage = state.unitUsage(id);
      const total = usage.itemCount + usage.trashedItemCount;
      if (total > 0) {
        return { success: false, message: `Cannot move to Trash: ${total} item(s) use this unit (including items in the Trash Bin). There is no override.` };
      }
    }

    if (['ppeItems', 'locations', 'attributes', 'itemGroups', 'kits'].includes(entityName as string)) {
      if (entityName === 'locations') {
        const loc = state.locations.find(l => l.id === id);
        const isScrap = loc?.stockCondition === 'Scrap' || loc?.locationType === 'Scrap';
        const hasStock = state.stockBalances.some(b => b.locationId === id && b.quantityOnHand > 0);
        const hasOpenLoans = state.issuances.some(i => i.locationId === id && (i.isLoan || !!i.expectedReturnDate) && i.status !== 'returned');
        const isOnlyLocation = state.ppeItems.some(p => p.active && !p.deletedAt && p.locationIds.length === 1 && p.locationIds[0] === id);

        if ((!isScrap && hasStock) || hasOpenLoans || isOnlyLocation) {
          const detail = (!isScrap && hasStock)
            ? 'Location holds stock (hard block with no override, move stock first).'
            : hasOpenLoans
            ? 'Location has open loans that must be closed first.'
            : 'Location is the sole location for active items.';
          return { success: false, message: `Deletion blocked: ${detail}` };
        }
      }

      const inUseCheck = state.checkInUse(entityName as any, id);
      if (inUseCheck.inUse) {
        const isAdmin = currentUser.role === 'Admin';
        if (!isAdmin) {
          return { success: false, message: `Cannot delete: in-use protection triggered. ${inUseCheck.reasons.join(' ')}` };
        }
        if (!overrideReason || overrideReason.trim().length < OVERRIDE_REASON_MIN) {
          return { success: false, message: `Admin override requires a reason of at least ${OVERRIDE_REASON_MIN} characters. In-use reasons: ${inUseCheck.reasons.join(' ')}` };
        }
      }
    }

    const list = state[entityName] as any[];
    const item = list.find(e => e.id === id);
    if (!item) return { success: false, message: 'Entity not found.' };

    const before = { ...item };
    const updated = { ...item, active: false, deletedAt: new Date().toISOString() };

    set((s) => ({
      [entityName]: (s[entityName] as any[]).map(e => e.id === id ? updated : e)
    } as Partial<AppState>));

    get().recordAudit({
      action: overrideReason ? 'DELETE_WITH_OVERRIDE' : 'SOFT_DELETE',
      objectType: String(entityName),
      objectReference: id,
      before,
      after: updated,
      reason: overrideReason || 'Moved to Trash Bin'
    });

    return { success: true };
  },

  toggleEntityActive: (entityName, id, active, overrideReason) => {
    const state = get();
    const currentUser = state.currentUser;

    // PPE-052 / PPE-053: a unit in use (trashed items included) cannot be deactivated. No override.
    if (!active && entityName === 'units') {
      const usage = state.unitUsage(id);
      const total = usage.itemCount + usage.trashedItemCount;
      if (total > 0) {
        return { success: false, message: `Cannot deactivate: ${total} item(s) use this unit (including items in the Trash Bin). There is no override.` };
      }
    }

    if (!active && ['ppeItems', 'locations', 'attributes', 'itemGroups', 'kits'].includes(entityName as string)) {
      if (entityName === 'locations') {
        const loc = state.locations.find(l => l.id === id);
        const isScrap = loc?.stockCondition === 'Scrap' || loc?.locationType === 'Scrap';
        const hasStock = state.stockBalances.some(b => b.locationId === id && b.quantityOnHand > 0);
        const hasOpenLoans = state.issuances.some(i => i.locationId === id && (i.isLoan || !!i.expectedReturnDate) && i.status !== 'returned');
        const isOnlyLocation = state.ppeItems.some(p => p.active && !p.deletedAt && p.locationIds.length === 1 && p.locationIds[0] === id);

        if ((!isScrap && hasStock) || hasOpenLoans || isOnlyLocation) {
          const detail = (!isScrap && hasStock)
            ? 'Location holds stock (hard block with no override, move stock first).'
            : hasOpenLoans
            ? 'Location has open loans that must be closed first.'
            : 'Location is the sole location for active items.';
          return { success: false, message: `Deactivation blocked: ${detail}` };
        }
      }

      const inUseCheck = state.checkInUse(entityName as any, id);
      if (inUseCheck.inUse) {
        const isAdmin = currentUser.role === 'Admin';
        if (!isAdmin) {
          return { success: false, message: `Cannot deactivate: in-use protection active. ${inUseCheck.reasons.join(' ')}` };
        }
        if (!overrideReason || overrideReason.trim().length < OVERRIDE_REASON_MIN) {
          return { success: false, message: `Admin override requires a reason of at least ${OVERRIDE_REASON_MIN} characters. ${inUseCheck.reasons.join(' ')}` };
        }
      }
    }

    const list = state[entityName] as any[];
    const item = list.find(e => e.id === id);
    if (!item) return { success: false, message: 'Entity not found.' };

    const before = { ...item };
    const updated = { ...item, active };

    set((s) => ({
      [entityName]: (s[entityName] as any[]).map(e => e.id === id ? updated : e)
    } as Partial<AppState>));

    get().recordAudit({
      action: active ? 'ACTIVATE' : (overrideReason ? 'DEACTIVATE_WITH_OVERRIDE' : 'DEACTIVATE'),
      objectType: String(entityName),
      objectReference: id,
      before,
      after: updated,
      reason: overrideReason
    });

    return { success: true };
  },

  restoreEntity: (entityName, id, newCode) => {
    const state = get();
    const list = state[entityName] as any[];
    const item = list.find(e => e.id === id);
    if (!item) return { success: false, message: 'Entity not found.' };

    // PPE-048 / PPE-055: the code must not be taken by another record; Admin may give a new code.
    const codeField = entityName === 'ppeItems' ? 'itemCode' : (entityName === 'kits' ? null : 'code');
    let restoredCode: string | undefined;
    if (codeField) {
      const wanted = String(newCode ?? item[codeField] ?? '').trim();
      if (!wanted) return { success: false, message: 'A code is required to restore.' };
      if (entityName === 'units' && !UNIT_CODE_PATTERN.test(wanted)) {
        return { success: false, message: 'Code must be one word (letters, digits, dash or underscore).' };
      }
      // Units: trashed units count for uniqueness. Other types: compare with records outside the Trash Bin.
      const clash = list.some(e => e.id !== id && (entityName === 'units' || !e.deletedAt) &&
        String(e[codeField] ?? '').toUpperCase() === wanted.toUpperCase());
      if (clash) {
        return { success: false, codeTaken: true, message: `Code ${wanted} is already used by another record. Enter a new code to restore.` };
      }
      restoredCode = entityName === 'units' ? wanted.toUpperCase() : wanted;
    }

    // Dependency validation on restore
    if (entityName === 'ppeItems') {
      const parentGroup = state.itemGroups.find(g => g.id === item.itemGroupId);
      if (parentGroup && (parentGroup.deletedAt || !parentGroup.active)) {
        return { success: false, message: `Cannot restore item: its Item Group (${parentGroup.name}) is deleted or inactive. Restore the group first.` };
      }
    } else if (entityName === 'itemGroups') {
      const missingAttrs = item.attributeIds.filter((attrId: string) => {
        const attr = state.attributes.find(a => a.id === attrId);
        return !attr || attr.deletedAt;
      });
      if (missingAttrs.length > 0) {
        return { success: false, message: 'Cannot restore Item Group: some assigned attributes are deleted.' };
      }
    }

    const before = { ...item };
    // PPE-055: a restored unit comes back Inactive; Admin turns it on.
    const updated = {
      ...item,
      ...(codeField && restoredCode ? { [codeField]: restoredCode } : {}),
      active: entityName === 'units' ? false : true,
      deletedAt: null
    };

    set((s) => ({
      [entityName]: (s[entityName] as any[]).map(e => e.id === id ? updated : e)
    } as Partial<AppState>));

    get().recordAudit({
      action: 'RESTORE',
      objectType: String(entityName),
      objectReference: (codeField && updated[codeField]) || id,
      before,
      after: updated,
      reason: restoredCode && codeField && restoredCode !== item[codeField]
        ? `Restored from Trash Bin with new code ${restoredCode}`
        : 'Restored from Trash Bin'
    });

    return { success: true };
  },

  // Rule G10: Permanent Purge from Trash
  purgeEntity: (entityName, id) => {
    const state = get();
    // Rule G10: Protect records with transaction history
    let hasHistory = false;
    if (entityName === 'ppeItems') {
      // Serial history is never removed, so an item with serials is retained with it (PPE-059).
      hasHistory = state.itemHasTransactions(id);
    } else if (entityName === 'units') {
      // PPE-055: only unused units can be trashed, but re-check before a permanent delete.
      const usage = state.unitUsage(id);
      hasHistory = usage.itemCount + usage.trashedItemCount > 0;
    } else if (entityName === 'locations') {
      hasHistory = state.stockMovements.some(m => m.locationId === id || m.toLocationId === id) || state.issuances.some(i => i.locationId === id);
    } else if (entityName === 'kits') {
      hasHistory = state.issuances.some(i => i.kitId === id);
    }

    if (hasHistory) {
      return { success: false, message: 'Cannot permanently delete: record is retained indefinitely because it has historical transactions (G10).' };
    }

    const list = state[entityName] as any[];
    const item = list.find(e => e.id === id);
    if (!item) return { success: false, message: 'Entity not found.' };

    set((s) => ({
      [entityName]: (s[entityName] as any[]).filter(e => e.id !== id)
    } as Partial<AppState>));

    get().recordAudit({
      action: 'PERMANENT_PURGE',
      objectType: String(entityName),
      objectReference: item.code || item.itemCode || item.name || id,
      before: item,
      reason: 'Permanently purged from Trash Bin'
    });

    return { success: true };
  },

  purgeEligibleTrash: () => {
    const state = get();
    const retentionDays = state.moduleSettings.trashRetentionDays || 90;
    const now = new Date().getTime();
    let purgedCount = 0;

    const types: (keyof AppState)[] = ['ppeItems', 'locations', 'attributes', 'itemGroups', 'kits', 'units'];
    types.forEach(t => {
      const list = state[t] as any[];
      if (Array.isArray(list)) {
        list.forEach(item => {
          if (item.deletedAt) {
            const ageDays = (now - new Date(item.deletedAt).getTime()) / (1000 * 60 * 60 * 24);
            if (ageDays >= retentionDays) {
              const res = get().purgeEntity(t, item.id);
              if (res.success) purgedCount++;
            }
          }
        });
      }
    });

    return { purgedCount };
  },

  saveOpeningBalance: (ob) => {
    // PPE-057: for a tracked item, quantity equals the serials entered; validate when it leaves Draft.
    const state0 = get();
    const lines = ob.lines.map(l => {
      const item = state0.ppeItems.find(p => p.id === l.ppeItemId);
      return item?.serialTracked ? { ...l, quantity: (l.serialNumbers || []).length } : l;
    });
    ob = { ...ob, lines };
    // Cancelled and Rejected are final: the way on is Clone (BD-I515, BD-I520).
    const previous = state0.openingBalances.find(o => o.id === ob.id);
    if (previous && (previous.status === 'Cancelled' || previous.status === 'Rejected' || previous.status === 'Approved')) {
      return { success: false, message: `A ${previous.status} document cannot be changed. Clone it to start a new Draft.` };
    }
    if (ob.status !== 'Draft') {
      const err = validateOpeningBalanceSerials(state0, ob) || validateReceiptLines(state0, ob);
      if (err) return { success: false, message: err };
    }
    // One Opening Balance per location: not when one is Done or already in progress. A Goods Receipt has no such limit.
    if ((ob.receiptType || 'Opening Balance') === 'Opening Balance') {
      const st = locationObStatus(state0, ob.locationId, ob.id);
      if (st === 'Done') return { success: false, message: 'This location already has its Opening Balance. Use a Goods Receipt.' };
      if (st === 'In Progress') return { success: false, message: 'An Opening Balance for this location is already in progress.' };
    }
    set((state) => {
      const idx = state.openingBalances.findIndex(o => o.id === ob.id);
      if (idx >= 0) {
        const newObs = [...state.openingBalances];
        newObs[idx] = ob;
        return { openingBalances: newObs };
      }
      return { openingBalances: [...state.openingBalances, ob] };
    });
    get().recordAudit({
      action: ob.receiptType === 'Goods Receipt' ? 'SAVE_GOODS_RECEIPT' : 'SAVE_OPENING_BALANCE',
      objectType: 'OpeningBalance',
      objectReference: ob.id,
      after: ob
    });

    // Both receipt types go through approval: nothing posts until it is approved.
    return { success: true, applied: false };
  },

  // Cancel a Draft (BD-I515, BD-I520).
  cancelOpeningBalance: (id, byId) => {
    const ob = get().openingBalances.find(o => o.id === id);
    if (!ob) return { success: false, message: 'Document not found.' };
    if (ob.status !== 'Draft') return { success: false, message: 'Only a Draft can be cancelled.' };
    set(s => ({ openingBalances: s.openingBalances.map(o => o.id === id ? { ...o, status: 'Cancelled' as const } : o) }));
    get().recordAudit({ action: 'CANCEL_RECEIPT', objectType: 'OpeningBalance', objectReference: ob.reference || id, performedBy: byId });
    return { success: true };
  },

  // Clone from any status into a new Draft (BD-I515, BD-I520).
  cloneOpeningBalance: (id, byId) => {
    const ob = get().openingBalances.find(o => o.id === id);
    if (!ob) return { success: false, message: 'Document not found.' };
    const type = ob.receiptType || 'Opening Balance';
    const draft: OpeningBalance = {
      ...JSON.parse(JSON.stringify(ob)),
      id: generateId(),
      reference: `ADJ-${type === 'Goods Receipt' ? 'GR' : 'OB'}-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`,
      status: 'Draft',
      preparedBy: byId,
      approvedBy: undefined, approvedAt: undefined, rejectionReason: undefined, submittedAt: undefined,
      pastExpiryConfirmed: false,
      clonedFromId: ob.id,
      createdAt: new Date().toISOString(),
      lines: ob.lines.map(l => ({ ...JSON.parse(JSON.stringify(l)), id: generateId() })),
    };
    // A cloned Opening Balance obeys the same one-per-location rule.
    if (type === 'Opening Balance') {
      const st = locationObStatus(get(), ob.locationId, ob.id);
      if (st !== 'Open') return { success: false, message: st === 'Done' ? 'This location already has its Opening Balance.' : 'An Opening Balance for this location is already in progress.' };
    }
    set(s => ({ openingBalances: [...s.openingBalances, draft] }));
    get().recordAudit({ action: 'CLONE_RECEIPT', objectType: 'OpeningBalance', objectReference: draft.reference || draft.id, details: `Cloned from ${ob.reference || ob.id}`, performedBy: byId });
    return { success: true, id: draft.id };
  },

  approveOpeningBalance: (id, approverId) => {
    const state = get();
    const ob = state.openingBalances.find(o => o.id === id);
    if (!ob || ob.status !== 'Pending Approval') return { success: false, message: 'Opening balance document not found or not pending approval.' };

    const isReceipt = ob.receiptType === 'Goods Receipt';
    const loc = state.locations.find(l => l.id === ob.locationId);
    // Goods Receipts stay open at any time, with or without an Opening Balance (BD-I520). A second Opening Balance never posts.
    if (!isReceipt && (loc?.openingBalanceClosed || state.openingBalances.some(o => o.id !== ob.id && (o.receiptType || 'Opening Balance') === 'Opening Balance' && o.locationId === ob.locationId && o.status === 'Approved'))) {
      return { success: false, message: 'This location already has its Opening Balance. Use a Goods Receipt or a stock adjustment (PPE-024).' };
    }
    if (loc?.stockCondition === 'Scrap' || loc?.locationType === 'Scrap') {
      return { success: false, message: 'Scrap location cannot have opening balance. Scrap stock comes only from returns and Stock OUT (PPE-024).' };
    }
    // Every line is checked again on approval: a batch posted meanwhile blocks it (reject and clone).
    const batchErr = validateReceiptLines(state, ob);
    if (batchErr) return { success: false, message: batchErr };

    const ref = ob.reference || `ADJ-${isReceipt ? 'GR' : 'OB'}-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;

    // PPE-057: register one In Stock unit per serial for tracked lines. All lines or nothing.
    const serialErr = validateOpeningBalanceSerials(state, ob);
    if (serialErr) return { success: false, message: serialErr };
    let serialUnits = state.serialUnits;
    let serialEvents = state.serialEvents;
    for (const line of ob.lines) {
      const item = state.ppeItems.find(p => p.id === line.ppeItemId);
      if (!item?.serialTracked) continue;
      const res = registerSerialUnits(serialUnits, serialEvents, {
        ppeItemId: line.ppeItemId,
        serials: line.serialNumbers || [],
        locationId: ob.locationId,
        batchNumber: line.batchNumber,
        userId: approverId,
        reference: ref,
      }, state.describeSerialLocation);
      if (!res.ok) return { success: false, message: res.errors[0].message };
      serialUnits = res.serialUnits;
      serialEvents = res.serialEvents;
    }

    const newObs = state.openingBalances.map(o =>
      o.id === id ? { ...o, reference: ref, status: 'Approved' as const, approvedBy: approverId, approvedAt: new Date().toISOString() } : o
    );

    // Create batch records
    const newBatches: Batch[] = ob.lines.map(line => ({
      id: generateId(),
      batchNumber: line.batchNumber,
      ppeItemId: line.ppeItemId,
      locationId: ob.locationId,
      quantity: line.quantity,
      availableQty: line.quantity,
      quarantinedQty: 0,
      isQuarantined: false,
      expiryDate: line.expiryDate || new Date(new Date().setFullYear(new Date().getFullYear() + 2)).toISOString(),
      variantKey: receiptVariantKey(state, line) || undefined,
      costPerUnit: line.costPerUnit,
      status: 'Active' as const,
      openingBalanceId: ob.id,
      createdAt: new Date().toISOString()
    }));

    // Update stock balances
    let newBalances = [...state.stockBalances];
    ob.lines.forEach(line => {
      const balIdx = newBalances.findIndex(b => b.ppeItemId === line.ppeItemId && b.locationId === ob.locationId);
      if (balIdx >= 0) {
        newBalances[balIdx] = { 
          ...newBalances[balIdx], 
          quantityOnHand: newBalances[balIdx].quantityOnHand + line.quantity 
        };
      } else {
        newBalances.push({ 
          id: generateId(), 
          ppeItemId: line.ppeItemId, 
          locationId: ob.locationId, 
          quantityOnHand: line.quantity,
          quarantinedOnHand: 0
        });
      }
    });

    // An approved Opening Balance sets the location status to Done.
    const approvedAt = new Date().toISOString();
    set({
      openingBalances: newObs, batches: [...state.batches, ...newBatches], stockBalances: newBalances, serialUnits, serialEvents,
      ledger: [...state.ledger, ...ledgerLines(ob.lines.map(l => ({
        date: approvedAt, docDate: ob.referenceDate, docType: isReceipt ? 'Goods Receipt' as const : 'Opening Balance' as const, reference: ref, documentId: ob.id,
        ppeItemId: l.ppeItemId, locationId: ob.locationId, batchNumber: l.batchNumber, variantKey: receiptVariantKey(state, l), qty: l.quantity,
        doneBy: ob.preparedBy, approvedBy: approverId,
      })))],
      ...(isReceipt ? {} : { locations: state.locations.map(l => l.id === ob.locationId ? { ...l, openingBalanceClosed: true } : l) }),
    });

    get().recordAudit({
      action: isReceipt ? 'APPROVE_GOODS_RECEIPT' : 'APPROVE_OPENING_BALANCE',
      objectType: 'OpeningBalance',
      objectReference: ref,
      details: isReceipt ? `Goods Receipt from ${ob.supplier || '-'} (${ob.deliveryNote || '-'}): ${ob.lines.length} new batch(es)` : undefined,
      performedBy: approverId
    });

    return { success: true };
  },

  rejectOpeningBalance: (id, reason) => {
    if (!reason?.trim()) return; // a rejection needs a reason
    if (get().openingBalances.find(o => o.id === id)?.status !== 'Pending Approval') return;
    set((state) => ({
      openingBalances: state.openingBalances.map(o => 
        o.id === id ? { ...o, status: 'Rejected' as const, rejectionReason: reason } : o
      )
    }));
    get().recordAudit({
      action: 'REJECT_OPENING_BALANCE',
      objectType: 'OpeningBalance',
      objectReference: id,
      reason
    });
  },

  // Close Opening Balance Lock (PPE-024)
  closeOpeningBalance: (locationId, byId) => {
    const loc = get().locations.find(l => l.id === locationId);
    if (!loc) return;

    set((state) => ({
      locations: state.locations.map(l => l.id === locationId ? { ...l, openingBalanceClosed: true } : l)
    }));

    get().recordAudit({
      action: 'CLOSE_OPENING_BALANCE',
      objectType: 'Location',
      objectReference: locationId,
      performedBy: byId,
      reason: 'Opening balance permanently closed for location'
    });
  },

  // Stock Adjustment (PPE-025, PPE-026)
  adjustStock: (adjustment) => {
    const state = get();
    const loc = state.locations.find(l => l.id === adjustment.locationId);
    const fail = (message: string) => ({ success: false, message });
    if (adjustment.type === 'IN' && (loc?.stockCondition === 'Scrap' || loc?.locationType === 'Scrap')) {
      return { success: false, message: 'Scrap stock comes only from returns and Stock OUT (Rule G6).' };
    }

    // BD-I518: a physical count never applies directly, it waits for approval.
    if (adjustment.type === 'COUNT') return submitStockCount(get, set, adjustment);

    // BD-I516: Stock IN adds to a batch that already exists at the location. New batches come from a Goods Receipt.
    if (adjustment.type === 'IN') {
      const exists = state.batches.some(b => b.batchNumber === adjustment.batchNumber && b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
      if (!exists) return fail('This batch does not exist at the location. New batches come only from a Goods Receipt or an Opening Balance (BD-I515).');
    }

    // BD-I517: every Stock OUT reason has its own stock effect.
    if (adjustment.type === 'OUT') {
      const reason: string = adjustment.reasonCategory;
      const fromScrap = isScrapLoc(loc);
      if (reason === 'Disposed') {
        if (!fromScrap) return fail('Disposed is recorded only from a Scrap location (physical disposal).');
        adjustment = { ...adjustment, destinationLocationId: undefined };
      } else if (reason === 'Damaged in Store' || reason === 'Expired') {
        if (fromScrap) return fail('Stock in a Scrap location is already scrapped. Use Disposed to remove it for good.');
        if (!adjustment.destinationLocationId) {
          const scrapLoc = findSiteLocation(state.locations, adjustment.locationId, 'Scrap');
          if (!scrapLoc) return fail(missingSiteLocationMessage('Scrap', loc));
          adjustment = { ...adjustment, destinationLocationId: scrapLoc.id };
        }
      } else if (reason === 'Lost or Stolen' || reason === 'Stolen' || reason === 'Written Off') {
        adjustment = { ...adjustment, destinationLocationId: undefined }; // gone: no Scrap movement
      }
      // Quantity can never be above what is available.
      const outItem = state.ppeItems.find(p => p.id === adjustment.ppeItemId);
      if (!outItem?.serialTracked) {
        const qty = Math.abs(adjustment.quantityDelta);
        const bal = state.stockBalances.find(b => b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        const avail = bal ? Math.max(0, bal.quantityOnHand - (reason === 'Disposed' ? 0 : (bal.quarantinedOnHand || 0))) : 0;
        if (reason !== 'Quarantined' && qty > avail) return fail(`Quantity above Available (Available: ${avail}, Requested: ${qty}).`);
        const batch = state.batches.find(b => b.batchNumber === adjustment.batchNumber && b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        if (batch && qty > batch.availableQty && reason !== 'Disposed') return fail(`Batch ${batch.batchNumber} has only ${batch.availableQty} available.`);
      }
    }

    const status = adjustment.status || 'applied';
    const isApplied = status === 'applied';
    const adjId = adjustment.id || generateId();

    // PPE-057 / PPE-058: serial-tracked items move by serial, quantity = serial count.
    const trackedItem = state.ppeItems.find(p => p.id === adjustment.ppeItemId);
    let serialUnits = state.serialUnits;
    let serialEvents = state.serialEvents;
    if (trackedItem?.serialTracked) {
      if (isQuarantineReason(adjustment.reasonCategory)) {
        return { success: false, message: 'Quarantine is not available for a serial-tracked item. Use a Stock OUT reason that names what happened to each unit.' };
      }
      if (adjustment.type === 'IN') {
        const serials: string[] = adjustment.serialNumbers || [];
        if (serials.length === 0) return { success: false, message: `${trackedItem.itemCode} is serial tracked: enter one serial number per unit.` };
        const errors = state.validateNewSerials(trackedItem.id, serials);
        if (errors.length > 0) return { success: false, message: errors[0].message };
        adjustment = { ...adjustment, quantityDelta: serials.length };
        if (isApplied) {
          const res = registerSerialUnits(serialUnits, serialEvents, {
            ppeItemId: trackedItem.id, serials, locationId: adjustment.locationId,
            batchNumber: adjustment.batchNumber, userId: adjustment.submittedBy, reference: adjustment.reference,
          }, state.describeSerialLocation);
          if (!res.ok) return { success: false, message: res.errors[0].message };
          serialUnits = res.serialUnits;
          serialEvents = res.serialEvents;
        }
      } else {
        const ids: string[] = adjustment.serialIds || [];
        const res = moveSerialUnits(serialUnits, serialEvents, stockOutMove(adjustment, trackedItem.id, ids), state.describeSerialLocation);
        if (!res.ok) return { success: false, message: res.message };
        adjustment = { ...adjustment, quantityDelta: -ids.length };
        if (isApplied) {
          serialUnits = res.serialUnits;
          serialEvents = res.serialEvents;
        }
      }
    }

    const adjWithId: StockAdjustment = { ...adjustment, status, id: adjId, createdAt: new Date().toISOString() };

    let newBalances = [...state.stockBalances];
    let newBatches = [...state.batches];
    let newMovements = [...state.stockMovements];
    let newScraps = [...state.scrapEntries];

    if (isApplied) {
      if (adjustment.reasonCategory === 'Quarantined') {
        // Rule G9: Quarantine moves available stock to quarantined stock without reducing total On Hand
        const qQty = Math.abs(adjustment.quantityDelta);
        const balIdx = newBalances.findIndex(b => b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        if (balIdx >= 0) {
          newBalances[balIdx] = { 
            ...newBalances[balIdx], 
            quarantinedOnHand: (newBalances[balIdx].quarantinedOnHand || 0) + qQty 
          };
        } else {
          newBalances.push({
            id: generateId(),
            ppeItemId: adjustment.ppeItemId,
            locationId: adjustment.locationId,
            quantityOnHand: qQty,
            quarantinedOnHand: qQty
          });
        }

        const batchIdx = newBatches.findIndex(b => b.batchNumber === adjustment.batchNumber && b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        if (batchIdx >= 0) {
          const curBatch = newBatches[batchIdx];
          newBatches[batchIdx] = {
            ...curBatch,
            availableQty: Math.max(0, curBatch.availableQty - qQty),
            quarantinedQty: (curBatch.quarantinedQty || 0) + qQty,
            isQuarantined: true,
            quarantineReason: adjustment.reason
          };
        }
      } else {
        // Standard Stock IN / OUT
        const balIdx = newBalances.findIndex(b => b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        if (balIdx >= 0) {
          newBalances[balIdx] = { 
            ...newBalances[balIdx], 
            quantityOnHand: Math.max(0, newBalances[balIdx].quantityOnHand + adjustment.quantityDelta) 
          };
        } else if (adjustment.quantityDelta > 0) {
          newBalances.push({ 
            id: generateId(), 
            ppeItemId: adjustment.ppeItemId, 
            locationId: adjustment.locationId, 
            quantityOnHand: adjustment.quantityDelta,
            quarantinedOnHand: 0
          });
        }

        // If Damaged or Written Off routed to a Scrap location (PPE-026)
        if (adjustment.destinationLocationId && adjustment.quantityDelta < 0) {
          const scrapQty = Math.abs(adjustment.quantityDelta);
          const destLocIdx = newBalances.findIndex(b => b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.destinationLocationId);
          if (destLocIdx >= 0) {
            newBalances[destLocIdx] = {
              ...newBalances[destLocIdx],
              quantityOnHand: newBalances[destLocIdx].quantityOnHand + scrapQty
            };
          } else {
            newBalances.push({
              id: generateId(),
              ppeItemId: adjustment.ppeItemId,
              locationId: adjustment.destinationLocationId,
              quantityOnHand: scrapQty,
              quarantinedOnHand: 0
            });
          }

          newScraps.push({
            id: generateId(),
            ppeItemId: adjustment.ppeItemId,
            locationId: adjustment.destinationLocationId,
            batchNumber: adjustment.batchNumber,
            quantity: scrapQty,
            reason: `Scrapped via Stock OUT (${adjustment.reasonCategory}): ${adjustment.reason}`,
            relatedReferenceId: adjWithId.reference,
            reversed: false,
            scrappedBy: adjustment.submittedBy,
            createdAt: new Date().toISOString()
          });
        }

        // Batch update
        const batchIdx = newBatches.findIndex(b => b.batchNumber === adjustment.batchNumber && b.ppeItemId === adjustment.ppeItemId && b.locationId === adjustment.locationId);
        if (batchIdx >= 0) {
          const updatedAvail = Math.max(0, newBatches[batchIdx].availableQty + adjustment.quantityDelta);
          newBatches[batchIdx] = { 
            ...newBatches[batchIdx], 
            quantity: newBatches[batchIdx].quantity + (adjustment.quantityDelta > 0 ? adjustment.quantityDelta : 0),
            availableQty: updatedAvail,
            status: updatedAvail <= 0 ? 'Depleted' : 'Active'
          };
        } else if (adjustment.quantityDelta > 0) {
          newBatches.push({
            id: generateId(),
            batchNumber: adjustment.batchNumber,
            ppeItemId: adjustment.ppeItemId,
            locationId: adjustment.locationId,
            quantity: adjustment.quantityDelta,
            availableQty: adjustment.quantityDelta,
            quarantinedQty: 0,
            isQuarantined: false,
            expiryDate: adjustment.manufacturerExpiryDate || new Date(new Date().setFullYear(new Date().getFullYear() + 2)).toISOString(),
            status: 'Active',
            createdAt: new Date().toISOString()
          });
        }
      }

      newMovements.push({
        id: generateId(),
        type: 'adjustment',
        ppeItemId: adjustment.ppeItemId,
        locationId: adjustment.locationId,
        quantity: adjustment.quantityDelta,
        reason: `${adjustment.reasonCategory}: ${adjustment.reason}`,
        reference: adjustment.reference,
        createdBy: adjustment.submittedBy,
        createdAt: new Date().toISOString()
      });
    }

    set((state) => ({
      stockAdjustments: [adjWithId, ...state.stockAdjustments],
      ledger: isApplied ? [...state.ledger, ...ledgerLines(adjustmentLedger(adjWithId, new Date().toISOString(), adjustment.submittedBy))] : state.ledger,
      stockBalances: isApplied ? newBalances : state.stockBalances,
      batches: isApplied ? newBatches : state.batches,
      stockMovements: isApplied ? newMovements : state.stockMovements,
      scrapEntries: isApplied ? newScraps : state.scrapEntries,
      serialUnits,
      serialEvents
    }));

    get().recordAudit({
      action: isApplied ? 'STOCK_ADJUSTMENT_APPLIED' : 'STOCK_ADJUSTMENT_SUBMITTED',
      objectType: 'StockAdjustment',
      objectReference: adjWithId.reference,
      after: adjWithId,
      performedBy: adjustment.submittedBy,
      reason: adjustment.reason
    });

    return { success: true, id: adjId };
  },

  reviewAdjustment: (id, status, reviewerId, reason) => {
    const state = get();
    const adj = state.stockAdjustments.find(a => a.id === id);
    if (!adj) return { success: false, message: 'Adjustment not found.' };
    if (adj.status !== 'pending') return { success: false, message: 'Adjustment is not pending approval.' };
    if (adj.type === 'COUNT') return reviewStockCount(get, set, adj, status, reviewerId, reason);

    let newBalances = [...state.stockBalances];
    let newBatches = [...state.batches];
    let newMovements = [...state.stockMovements];
    let serialUnits = state.serialUnits;
    let serialEvents = state.serialEvents;

    // PPE-057 / PPE-058: serials of a Risk Category III adjustment are registered or moved on approval.
    const item = state.ppeItems.find(p => p.id === adj.ppeItemId);
    if (status === 'approved' && item?.serialTracked) {
      if (adj.type === 'IN') {
        const res = registerSerialUnits(serialUnits, serialEvents, {
          ppeItemId: item.id, serials: adj.serialNumbers || [], locationId: adj.locationId,
          batchNumber: adj.batchNumber, userId: reviewerId, reference: adj.reference,
        }, state.describeSerialLocation);
        if (!res.ok) return { success: false, message: res.errors[0].message };
        serialUnits = res.serialUnits;
        serialEvents = res.serialEvents;
      } else {
        const res = moveSerialUnits(serialUnits, serialEvents, { ...stockOutMove(adj, item.id, adj.serialIds || []), userId: reviewerId }, state.describeSerialLocation);
        if (!res.ok) return { success: false, message: res.message };
        serialUnits = res.serialUnits;
        serialEvents = res.serialEvents;
      }
    }

    if (status === 'approved') {
      // Stock OUT routed to a Scrap location lands there on approval, as it does when posted directly.
      if (adj.destinationLocationId && adj.quantityDelta < 0) {
        newBalances = bumpBalance(newBalances, adj.ppeItemId, adj.destinationLocationId, Math.abs(adj.quantityDelta));
      }
      const balIdx = newBalances.findIndex(b => b.ppeItemId === adj.ppeItemId && b.locationId === adj.locationId);
      if (balIdx >= 0) {
        newBalances[balIdx] = { ...newBalances[balIdx], quantityOnHand: Math.max(0, newBalances[balIdx].quantityOnHand + adj.quantityDelta) };
      } else if (adj.quantityDelta > 0) {
        newBalances.push({ id: generateId(), ppeItemId: adj.ppeItemId, locationId: adj.locationId, quantityOnHand: adj.quantityDelta, quarantinedOnHand: 0 });
      }

      const batchIdx = newBatches.findIndex(b => b.batchNumber === adj.batchNumber && b.ppeItemId === adj.ppeItemId && b.locationId === adj.locationId);
      if (batchIdx >= 0) {
        const updatedAvail = Math.max(0, newBatches[batchIdx].availableQty + adj.quantityDelta);
        newBatches[batchIdx] = { 
          ...newBatches[batchIdx], 
          quantity: newBatches[batchIdx].quantity + (adj.quantityDelta > 0 ? adj.quantityDelta : 0),
          availableQty: updatedAvail,
          status: updatedAvail <= 0 ? 'Depleted' : 'Active'
        };
      } else if (adj.quantityDelta > 0) {
        newBatches.push({
          id: generateId(),
          batchNumber: adj.batchNumber || `B-${Date.now()}`,
          ppeItemId: adj.ppeItemId,
          locationId: adj.locationId,
          quantity: adj.quantityDelta,
          availableQty: adj.quantityDelta,
          quarantinedQty: 0,
          isQuarantined: false,
          expiryDate: new Date(new Date().setFullYear(new Date().getFullYear() + 2)).toISOString(),
          status: 'Active',
          createdAt: new Date().toISOString()
        });
      }

      newMovements.push({
        id: generateId(),
        type: 'adjustment',
        ppeItemId: adj.ppeItemId,
        locationId: adj.locationId,
        quantity: adj.quantityDelta,
        reason: `Approved: ${adj.reason}`,
        reference: adj.reference,
        approvedBy: reviewerId,
        createdBy: adj.submittedBy,
        createdAt: new Date().toISOString()
      });
    }

    const reviewedAt = new Date().toISOString();
    set({
      stockAdjustments: state.stockAdjustments.map(a => a.id === id ? { ...a, status, reviewedBy: reviewerId, reviewedAt } : a),
      ledger: status === 'approved' ? [...state.ledger, ...ledgerLines(adjustmentLedger(adj, reviewedAt, reviewerId))] : state.ledger,
      stockBalances: status === 'approved' ? newBalances : state.stockBalances,
      batches: status === 'approved' ? newBatches : state.batches,
      stockMovements: status === 'approved' ? newMovements : state.stockMovements,
      serialUnits,
      serialEvents
    });

    get().recordAudit({
      action: `STOCK_ADJUSTMENT_${status.toUpperCase()}`,
      objectType: 'StockAdjustment',
      objectReference: adj.reference,
      performedBy: reviewerId
    });
    return { success: true };
  },

  // Stock Transfer with G6 Condition & Capacity Enforcement
  transferStock: (ppeItemId, fromLocationId, toLocationId, batchNumber, quantity, byId, serialIds) => {
    const state = get();
    const fromLoc = state.locations.find(l => l.id === fromLocationId);
    const toLoc = state.locations.find(l => l.id === toLocationId);

    if (!fromLoc || !toLoc) return { success: false, message: 'Invalid source or destination location.' };
    if (fromLocationId === toLocationId) return { success: false, message: 'Source and destination must be different.' };

    // PPE-058: a tracked item transfers picked serials; quantity = serials picked, units stay In Stock.
    const trackedItem = state.ppeItems.find(p => p.id === ppeItemId);
    let serialMove: ReturnType<typeof moveSerialUnits> | null = null;
    const transferRef = `TRF-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;
    if (trackedItem?.serialTracked) {
      const ids = serialIds || [];
      const picked = state.serialUnits.filter(u => ids.includes(u.id));
      if (picked.some(u => u.batchNumber !== batchNumber)) {
        return { success: false, message: 'All picked serials must belong to the selected batch.' };
      }
      serialMove = moveSerialUnits(state.serialUnits, state.serialEvents, {
        ppeItemId, serialIds: ids,
        expect: { status: 'In Stock', locationId: fromLocationId },
        to: { status: 'In Stock', locationId: toLocationId },
        eventTypes: ['Transfer'], userId: byId, reference: transferRef,
      }, state.describeSerialLocation);
      if (!serialMove.ok) return { success: false, message: serialMove.message };
      quantity = ids.length;
    }

    // Rule G6: Stock Condition Transitions
    if (fromLoc.locationType === 'Scrap' || fromLoc.stockCondition === 'Scrap') {
      return { success: false, message: 'Items in Scrap can never be transferred out (Rule G6).' };
    }
    if (toLoc.locationType === 'Scrap' || toLoc.stockCondition === 'Scrap') {
      return { success: false, message: 'Stock cannot be moved into a Scrap location by transfer. Scrap comes only from returns and Stock OUT (Rule G6).' };
    }
    if ((fromLoc.locationType === 'Used' || fromLoc.stockCondition === 'Used') && toLoc.stockCondition === 'New') {
      return { success: false, message: 'Used items cannot be transferred into a New stock location (Rule G6).' };
    }

    // PPE-027: Item must be linked to destination location
    const item = state.ppeItems.find(p => p.id === ppeItemId);
    if (item && !item.locationIds.includes(toLocationId)) {
      return { success: false, message: `Item ${item.itemCode} is not linked to destination location ${toLoc.name} (PPE-027).` };
    }

    // Capacity Check
    const destTotalOnHand = state.stockBalances
      .filter(b => b.locationId === toLocationId)
      .reduce((sum, b) => sum + b.quantityOnHand, 0);

    // BD-I464: going over the destination capacity is a warning, never a block.
    const capacityWarning = toLoc.capacityUnits && (destTotalOnHand + quantity > toLoc.capacityUnits)
      ? `Destination capacity exceeded (${destTotalOnHand + quantity} / ${toLoc.capacityUnits} units).`
      : undefined;

    const sourceBatch = state.batches.find(b => b.batchNumber === batchNumber && b.ppeItemId === ppeItemId && b.locationId === fromLocationId);
    if (!sourceBatch || sourceBatch.availableQty < quantity) {
      return { success: false, message: `Insufficient batch quantity. Available: ${sourceBatch?.availableQty || 0}.` };
    }

    let newBalances = [...state.stockBalances];
    let newBatches = [...state.batches];
    let newMovements = [...state.stockMovements];

    // Source balance
    const fromIdx = newBalances.findIndex(b => b.ppeItemId === ppeItemId && b.locationId === fromLocationId);
    if (fromIdx >= 0) {
      newBalances[fromIdx] = { ...newBalances[fromIdx], quantityOnHand: Math.max(0, newBalances[fromIdx].quantityOnHand - quantity) };
    }

    // Target balance
    const toIdx = newBalances.findIndex(b => b.ppeItemId === ppeItemId && b.locationId === toLocationId);
    if (toIdx >= 0) {
      newBalances[toIdx] = { ...newBalances[toIdx], quantityOnHand: newBalances[toIdx].quantityOnHand + quantity };
    } else {
      newBalances.push({ id: generateId(), ppeItemId, locationId: toLocationId, quantityOnHand: quantity, quarantinedOnHand: 0 });
    }

    // Source batch update
    const srcBatchIdx = newBatches.findIndex(b => b.id === sourceBatch.id);
    const newSrcAvail = sourceBatch.availableQty - quantity;
    newBatches[srcBatchIdx] = {
      ...sourceBatch,
      availableQty: newSrcAvail,
      quantity: sourceBatch.quantity - quantity,
      status: newSrcAvail <= 0 ? 'Depleted' : 'Active'
    };

    // Target batch update or creation
    const tgtBatchIdx = newBatches.findIndex(b => b.batchNumber === batchNumber && b.ppeItemId === ppeItemId && b.locationId === toLocationId);
    if (tgtBatchIdx >= 0) {
      newBatches[tgtBatchIdx] = {
        ...newBatches[tgtBatchIdx],
        availableQty: newBatches[tgtBatchIdx].availableQty + quantity,
        quantity: newBatches[tgtBatchIdx].quantity + quantity,
        status: 'Active'
      };
    } else {
      newBatches.push({
        ...sourceBatch,
        id: generateId(),
        locationId: toLocationId,
        availableQty: quantity,
        quantity: quantity,
        quarantinedQty: 0,
        isQuarantined: false,
        status: 'Active',
        createdAt: new Date().toISOString()
      });
    }

    const ref = transferRef;
    newMovements.push({
      id: generateId(),
      type: 'transfer',
      ppeItemId,
      locationId: fromLocationId,
      toLocationId,
      quantity,
      reason: `Transfer from ${fromLoc.name} to ${toLoc.name}`,
      reference: ref,
      createdBy: byId,
      createdAt: new Date().toISOString()
    });

    const xferAt = new Date().toISOString();
    const xferBase = { date: xferAt, docType: 'Transfer' as const, reference: ref, ppeItemId, batchNumber, variantKey: sourceBatch.variantKey, doneBy: byId, approvedBy: byId };
    set({
      stockBalances: newBalances,
      batches: newBatches,
      stockMovements: newMovements,
      ledger: [...state.ledger, ...ledgerLines([{ ...xferBase, locationId: fromLocationId, qty: -quantity }, { ...xferBase, locationId: toLocationId, qty: quantity }])],
      ...(serialMove && serialMove.ok ? { serialUnits: serialMove.serialUnits, serialEvents: serialMove.serialEvents } : {})
    });

    get().recordAudit({
      action: 'STOCK_TRANSFER',
      objectType: 'Transfer',
      objectReference: ref,
      details: `Transferred ${quantity} units from ${fromLoc.name} (${fromLoc.stockCondition}) to ${toLoc.name} (${toLoc.stockCondition})` + (capacityWarning ? `. Warning: ${capacityWarning}` : '') +
        (serialMove && serialMove.ok ? ` (serials: ${serialMove.moved.map(u => u.serial).join(', ')})` : ''),
      after: serialMove && serialMove.ok ? { serials: serialMove.moved.map(u => u.serial) } : undefined,
      performedBy: byId
    });

    return capacityWarning ? { success: true, message: capacityWarning } : { success: true };
  },

  // G9 Quarantine Management
  quarantineBatch: (batchId, quantity, reason, byId) => {
    const state = get();
    const batch = state.batches.find(b => b.id === batchId);
    if (!batch || batch.availableQty < quantity) return;
    // Serial units have no Quarantined status, so tracked stock cannot be quarantined.
    if (state.ppeItems.find(p => p.id === batch.ppeItemId)?.serialTracked) return;

    const newAvail = batch.availableQty - quantity;
    const newQuar = (batch.quarantinedQty || 0) + quantity;

    set({
      batches: state.batches.map(b => b.id === batchId ? {
        ...b,
        availableQty: newAvail,
        quarantinedQty: newQuar,
        isQuarantined: true,
        quarantineReason: reason
      } : b),
      stockBalances: state.stockBalances.map(bal => 
        (bal.ppeItemId === batch.ppeItemId && bal.locationId === batch.locationId)
          ? { ...bal, quarantinedOnHand: (bal.quarantinedOnHand || 0) + quantity }
          : bal
      )
    });

    get().recordAudit({
      action: 'BATCH_QUARANTINE',
      objectType: 'Batch',
      objectReference: batch.batchNumber,
      details: `Quarantined ${quantity} units: ${reason}`,
      performedBy: byId,
      reason
    });
  },

  releaseQuarantineBatch: (batchId, quantity, byId) => {
    const state = get();
    const batch = state.batches.find(b => b.id === batchId);
    if (!batch || (batch.quarantinedQty || 0) < quantity) return;

    const newQuar = (batch.quarantinedQty || 0) - quantity;
    const newAvail = batch.availableQty + quantity;

    set({
      batches: state.batches.map(b => b.id === batchId ? {
        ...b,
        availableQty: newAvail,
        quarantinedQty: newQuar,
        isQuarantined: newQuar > 0,
        quarantineReason: newQuar > 0 ? b.quarantineReason : undefined
      } : b),
      stockBalances: state.stockBalances.map(bal => 
        (bal.ppeItemId === batch.ppeItemId && bal.locationId === batch.locationId)
          ? { ...bal, quarantinedOnHand: Math.max(0, (bal.quarantinedOnHand || 0) - quantity) }
          : bal
      )
    });

    get().recordAudit({
      action: 'BATCH_RELEASE_QUARANTINE',
      objectType: 'Batch',
      objectReference: batch.batchNumber,
      details: `Released ${quantity} quarantined units`,
      performedBy: byId
    });
  },

  // Lifespan & Gender Calculations
  calculateLifespanDate: (item, startDate = new Date()) => {
    const val = item.lifespanValue || 1;
    if (item.lifespanType === 'Days') return addDays(startDate, val).toISOString();
    if (item.lifespanType === 'Months') return addMonths(startDate, val).toISOString();
    return addYears(startDate, val).toISOString();
  },

  validateGenderMatch: (employeeId, ppeItemId, variantValueId) => {
    const state = get();
    const emp = state.employees.find(e => e.id === employeeId);
    const item = state.ppeItems.find(p => p.id === ppeItemId);
    if (!emp || !item) return { valid: true };

    const group = state.itemGroups.find(g => g.id === item.itemGroupId);
    if (!group || !group.requiresGenderMatch) return { valid: true };

    // Check item gender or variant gender
    const targetGender = item.gender;
    if (targetGender && targetGender !== 'Unisex' && emp.gender && targetGender !== emp.gender) {
      return { valid: false, reason: `Gender mismatch: Item is for ${targetGender}, employee is ${emp.gender} (Rule G4).` };
    }

    return { valid: true };
  },

  runNotificationChecks: () => {
    const s = get();
    const now = new Date();
    const out: AppNotification[] = [];
    const flags = { ...s.lowStockFlags };
    const make = (n: Omit<AppNotification, 'id' | 'createdAt' | 'read'>): AppNotification => ({ ...n, id: generateId(), createdAt: now.toISOString(), read: false });

    // BD-I466: once when Available drops below the Reorder Level at a location, again only after it recovered.
    for (const b of s.stockBalances) {
      const loc = s.locations.find(l => l.id === b.locationId);
      const item = s.ppeItems.find(p => p.id === b.ppeItemId);
      if (!loc || !item || !item.active || item.deletedAt || isScrapLoc(loc)) continue;
      const key = `low:${b.ppeItemId}:${b.locationId}`;
      const level = item.locationReorderLevels?.find(r => r.locationId === b.locationId)?.reorderLevel ?? item.reorderLevel;
      const available = b.quantityOnHand - (b.quarantinedOnHand || 0);
      if (!(level > 0) || available >= level) { delete flags[key]; continue; }
      if (!flags[key]) {
        flags[key] = true;
        out.push(make({ type: 'low_stock', title: 'Low stock', message: `${item.name} (${item.itemCode}) at ${loc.name}: Available ${available} is below the reorder level ${level}.`, locationId: loc.id, dedupeKey: `low:${b.ppeItemId}:${b.locationId}:${now.getTime()}` }));
      }
    }

    // BD-I473: one reminder per issued item, once it is within the lead time (or overdue).
    const settings = s.moduleSettings;
    const reminded = new Map<string, string>();
    for (const iss of s.issuances) {
      if (iss.isLoan || iss.reminderSentAt || !iss.expectedReplacementDate || (iss.status !== 'issued' && iss.status !== 'partially_returned')) continue;
      const emp = s.employees.find(e => e.id === iss.employeeId);
      if (!emp || emp.status === 'Terminated' || emp.status === 'Transferred' || !emp.active) continue;
      const item = s.ppeItems.find(p => p.id === iss.ppeItemId);
      const loc = s.locations.find(l => l.id === iss.locationId);
      let lead = settings.generalLeadTimeDays || 30;
      const byCategory = item && settings.categoryOverrides?.find(o => o.riskCategory === item.riskCategory);
      if (byCategory) lead = byCategory.leadTimeDays;
      const bySite = loc?.site && settings.siteLeadTimes?.find(x => x.site === loc.site);
      if (bySite) lead = bySite.leadTimeDays;
      const days = Math.ceil((new Date(iss.expectedReplacementDate).getTime() - now.getTime()) / 86400000);
      if (days > lead) continue;
      const what = `${item?.name || 'PPE'} (${days < 0 ? `overdue by ${-days} day(s)` : `due in ${days} day(s)`})`;
      out.push(make({ type: 'replacement_due', title: 'Replacement due', message: `Replacement for ${emp.name}: ${what}.`, locationId: iss.locationId, dedupeKey: `due:${iss.id}:officer` }));
      out.push(make({ type: 'replacement_due', title: 'Your PPE is due for replacement', message: `Your ${what}. Visit the store.`, userId: emp.id, dedupeKey: `due:${iss.id}:employee` }));
      reminded.set(iss.id, now.toISOString());
      // Email needs a backend. The failure for a missing address is logged so the officer still knows (BD-I473).
      get().recordAudit({
        action: emp.email ? 'REMINDER_EMAIL_NOT_SENT' : 'REMINDER_EMAIL_FAILED',
        objectType: 'Issuance', objectReference: iss.reference || iss.id,
        details: emp.email ? 'In-app reminders created. Email needs the backend service.' : `Employee ${emp.employeeCode} has no email on file. The officer was still notified in-app.`,
        performedBy: 'system',
      });
    }

    // BD-I470: loan past its return date: remind the Store Keeper (with the recipient phone) and the host.
    const known = new Set(s.notifications.map(n => n.dedupeKey));
    for (const loan of s.issuances) {
      if (!loan.isLoan || loan.status !== 'issued' || !loan.expectedReturnDate || new Date(loan.expectedReturnDate) >= now) continue;
      if (known.has(`loan:${loan.id}:officer`)) continue;
      out.push(make({ type: 'loan_overdue', title: 'Loan overdue', message: `Loan ${loan.reference}: ${loan.holderName} (${loan.companyName || loan.holderType || ''}) did not return on time. Call ${loan.contactNumber || 'no phone on file'}.`, locationId: loan.locationId, dedupeKey: `loan:${loan.id}:officer` }));
      if (loan.hostEmployeeId) out.push(make({ type: 'loan_overdue', title: 'Your visitor has an overdue loan', message: `Loan ${loan.reference} to ${loan.holderName} is overdue.`, userId: loan.hostEmployeeId, dedupeKey: `loan:${loan.id}:host` }));
    }

    const fresh = out.filter(n => !known.has(n.dedupeKey));
    const flagsChanged = Object.keys(flags).sort().join() !== Object.keys(s.lowStockFlags).sort().join();
    if (fresh.length === 0 && reminded.size === 0 && !flagsChanged) return { created: 0 };
    set(st => ({
      notifications: [...fresh, ...st.notifications],
      lowStockFlags: flags,
      issuances: reminded.size ? st.issuances.map(i => reminded.has(i.id) ? { ...i, reminderSentAt: reminded.get(i.id) } : i) : st.issuances,
    }));
    return { created: fresh.length };
  },

  notificationsFor: (user) => {
    const s = get();
    const u = user || s.currentUser;
    const mine = new Set(s.locations.filter(l => l.assignedStoreKeeperIds?.includes(u.id)).map(l => l.id));
    return s.notifications.filter(n => {
      if (n.userId) return n.userId === u.id;
      if (u.role === 'Admin' || u.role === 'HSE Supervisor') return true;
      return u.role === 'Store Keeper' && !!n.locationId && mine.has(n.locationId);
    });
  },

  markNotificationsRead: (ids) => set(s => ({ notifications: s.notifications.map(n => ids.includes(n.id) ? { ...n, read: true } : n) })),

  saveReportView: (name, filters, ownerId) => {
    const view: SavedReportView = { id: generateId(), name: name.trim() || 'Stock view', ownerId, filters: JSON.parse(JSON.stringify(filters)), createdAt: new Date().toISOString() };
    set(s => ({ savedViews: [...s.savedViews, view] }));
    return view;
  },
  deleteReportView: (id) => set(s => ({ savedViews: s.savedViews.filter(v => v.id !== id), reportSchedules: s.reportSchedules.filter(x => x.viewId !== id) })),

  saveReportSchedule: (input) => {
    const s = get();
    if (!s.savedViews.some(v => v.id === input.viewId)) return { success: false, message: 'Pick a saved view.' };
    // Users in the system only (Story 4)
    const bad = input.recipientIds.find(id => !s.employees.some(e => e.id === id));
    if (bad) return { success: false, message: 'Recipients must be users of the system.' };
    if (input.recipientIds.length === 0) return { success: false, message: 'Pick at least one recipient.' };
    const id = input.id || generateId();
    const existing = s.reportSchedules.find(x => x.id === id);
    const next: ReportSchedule = { ...input, id, createdAt: existing?.createdAt || new Date().toISOString(), lastRunAt: existing?.lastRunAt };
    set(st => ({ reportSchedules: existing ? st.reportSchedules.map(x => x.id === id ? next : x) : [...st.reportSchedules, next] }));
    return { success: true, id };
  },
  setSchedulePaused: (id, paused) => set(s => ({ reportSchedules: s.reportSchedules.map(x => x.id === id ? { ...x, paused } : x) })),
  deleteReportSchedule: (id) => set(s => ({ reportSchedules: s.reportSchedules.filter(x => x.id !== id) })),

  runReportSchedules: (now = new Date(), force) => {
    const s = get();
    const out: AppNotification[] = [];
    const ranIds = new Set<string>();
    const make = (n: Omit<AppNotification, 'id' | 'createdAt' | 'read'>): AppNotification => ({ ...n, id: generateId(), createdAt: now.toISOString(), read: false });
    for (const sch of s.reportSchedules) {
      if (!(force === sch.id || isScheduleDue(sch, now))) continue;
      const view = s.savedViews.find(v => v.id === sch.viewId);
      if (!view) continue;
      ranIds.add(sch.id);
      for (const rid of sch.recipientIds) {
        const user = s.employees.find(e => e.id === rid);
        // A deactivated recipient is skipped and the owner is told.
        if (!user || !user.active || user.status === 'Terminated' || user.status === 'Transferred' || user.status === 'Inactive') {
          out.push(make({ type: 'report', title: 'Scheduled report skipped', message: `"${view.name}" was not sent to ${user?.name || rid}: the user is inactive.`, userId: sch.ownerId, dedupeKey: `rep:${sch.id}:skip:${rid}:${now.getTime()}` }));
          continue;
        }
        // The copy is built with the recipient's own scope and permissions: locations and value follow them.
        const report = buildStockBalance(s, user, view.filters);
        const body = report.lines.length === 0
          ? 'No items match'
          : ` line(s), ${report.kpis.itemsBelowMin} below min, ${report.kpis.batchesExpiringSoon} expiring soon, ${report.kpis.expiredBatches} expired` + (report.kpis.totalValue === null ? '' : `, value ${Math.round(report.kpis.totalValue).toLocaleString()}`);
        out.push(make({ type: 'report', title: `Stock report: ${view.name}`, message: ` (${sch.format}). ${body}.`, userId: rid, link: `/reports/stock-balance?view=${view.id}`, dedupeKey: `rep:${sch.id}:${rid}:${now.getTime()}` }));
      }
    }
    if (ranIds.size === 0) return { sent: 0 };
    set(st => ({
      notifications: [...out, ...st.notifications],
      reportSchedules: st.reportSchedules.map(x => ranIds.has(x.id) ? { ...x, lastRunAt: now.toISOString() } : x),
    }));
    return { sent: out.filter(n => n.title.startsWith('Stock report')).length };
  },

  // Items an employee still holds (issued or partly returned), so a kit can flag them (BD-I468).
  activeHoldings: (employeeId, ppeItemId) =>
    get().issuances.filter(i =>
      i.employeeId === employeeId && !i.isLoan && i.ppeItemId === ppeItemId &&
      (i.status === 'issued' || i.status === 'partially_returned')),

  // Single Item Issuance (PPE-034, BD-I467 Replace)
  issueItem: (input) => {
    const { replace, ...base } = input;
    let issuanceData = base as Omit<Issuance, 'id' | 'status'>;
    const fail = (message: string) => ({ success: false, id: '', message });

    if (issuanceData.replacesIssuanceId && !replace) {
      return fail('Choose the condition of the old item to replace it (BD-I467).');
    }

    // BD-I467: check the new issue first, so a blocked issue leaves the old item with the employee.
    const blocked = validateIssue(get(), issuanceData);
    if (blocked) return fail(replace ? `${blocked} The old item stays with the employee.` : blocked);

    // Replace: return the old item and issue the new one as one transaction, one pair of signatures.
    let snapshot: StoreSnapshot | null = null;
    if (replace) {
      const s0 = get();
      const old = s0.issuances.find(i => i.id === replace.issuanceId);
      if (!old || old.isLoan || (old.status !== 'issued' && old.status !== 'partially_returned')) {
        return fail('The item to replace is not an active issuance.');
      }
      if (old.employeeId !== issuanceData.employeeId) return fail('The item to replace belongs to a different employee.');
      if (!issuanceData.storeKeeperSignature || !issuanceData.receiverSignature) {
        return fail('Both signatures are required. One pair covers the return and the issue.');
      }
      snapshot = takeSnapshot(s0);
      const heldSerials = old.serialIds?.filter(sid => !old.returnedSerialIds?.includes(sid));
      const ret = get().returnItem(
        old.id, replace.condition, replace.condition === 'lost' ? false : (replace.physicalReceiptConfirmed ?? true), issuanceData.issuedBy,
        {
          quantity: old.quantity,
          storeKeeperSignature: issuanceData.storeKeeperSignature,
          employeeSignature: issuanceData.receiverSignature,
          serialIds: old.serialIds?.length ? (replace.serialIds ?? heldSerials) : undefined,
        }
      );
      if (!ret.success) { set(snapshot); return fail(ret.message || 'The old item could not be returned.'); }
      issuanceData = { ...issuanceData, replacesIssuanceId: old.id };
    }

    const state = get();
    const id = generateId();
    const item = issuanceData.ppeItemId ? state.ppeItems.find(p => p.id === issuanceData.ppeItemId) : undefined;
    const ref = `ISS-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}-${id.slice(0, 3).toUpperCase()}`;

    // PPE-058: a tracked item is issued by serial; quantity = serials picked, units become Issued.
    let serialMove: ReturnType<typeof moveSerialUnits> | null = null;
    if (item?.serialTracked) {
      const ids = issuanceData.serialIds || [];
      serialMove = moveSerialUnits(state.serialUnits, state.serialEvents, {
        ppeItemId: item.id, serialIds: ids,
        expect: { status: 'In Stock', locationId: issuanceData.locationId },
        to: { status: 'Issued', holderEmployeeId: issuanceData.employeeId, holderName: issuanceData.holderName, holderIssuanceId: id },
        eventTypes: ['Issue'], userId: issuanceData.issuedBy, reference: ref,
      }, state.describeSerialLocation);
      if (!serialMove.ok) { if (snapshot) set(snapshot); return fail(serialMove.message || 'Serial numbers could not be issued.'); }
      issuanceData = { ...issuanceData, quantity: ids.length, serialIds: ids, batchNumber: undefined };
    } else if (issuanceData.serialIds?.length) {
      if (snapshot) set(snapshot);
      return fail('Serial numbers can only be picked for a serial-tracked item.');
    }

    // Auto-calculate expected replacement date from lifespan (Rule G5).
    // Reused stock keeps the life it had left (BD-I472): the clock does not restart.
    const issueDate = new Date(issuanceData.issueDate);
    let remaining: number | undefined;
    if (serialMove && serialMove.ok) {
      const days = serialMove.moved.map(u => u.remainingLifespanDays).filter((d): d is number => d !== undefined);
      if (days.length > 0) remaining = Math.min(...days);
    } else if (issuanceData.batchNumber) {
      const b = state.batches.find(x => x.batchNumber === issuanceData.batchNumber && x.ppeItemId === issuanceData.ppeItemId && x.locationId === issuanceData.locationId);
      if (b?.isReused && b.remainingLifespanDays !== undefined) remaining = b.remainingLifespanDays;
    }
    const expectedReplacementDate = item
      ? (remaining !== undefined ? replacementDateFromRemaining(issueDate, remaining) : get().calculateLifespanDate(item, issueDate))
      : undefined;

    const newIssuance: Issuance = {
      ...issuanceData,
      id,
      reference: ref,
      issuedQuantity: issuanceData.quantity,
      expectedReplacementDate,
      status: 'issued'
    };

    // Deduct stock
    let newBalances = [...state.stockBalances];
    let newBatches = serialMove && serialMove.ok
      ? deductSerialBatches(state.batches, serialMove.moved, issuanceData.locationId)
      : [...state.batches];
    let newMovements = [...state.stockMovements];

    if (issuanceData.ppeItemId) {
      const balIdx = newBalances.findIndex(b => b.ppeItemId === issuanceData.ppeItemId && b.locationId === issuanceData.locationId);
      if (balIdx >= 0) {
        newBalances[balIdx] = { ...newBalances[balIdx], quantityOnHand: Math.max(0, newBalances[balIdx].quantityOnHand - issuanceData.quantity) };
      }

      if (issuanceData.batchNumber) {
        const batchIdx = newBatches.findIndex(b => b.batchNumber === issuanceData.batchNumber && b.ppeItemId === issuanceData.ppeItemId && b.locationId === issuanceData.locationId);
        if (batchIdx >= 0) {
          const updatedAvail = Math.max(0, newBatches[batchIdx].availableQty - issuanceData.quantity);
          newBatches[batchIdx] = {
            ...newBatches[batchIdx],
            availableQty: updatedAvail,
            status: updatedAvail <= 0 ? 'Depleted' : 'Active'
          };
        }
      }

      newMovements.push({
        id: generateId(),
        type: 'out',
        ppeItemId: issuanceData.ppeItemId,
        locationId: issuanceData.locationId,
        quantity: issuanceData.quantity,
        reason: `Issued to ${issuanceData.employeeId ? 'Employee' : 'Visitor'}`,
        reference: ref,
        createdBy: issuanceData.issuedBy,
        createdAt: new Date().toISOString()
      });
    }

    let updatedIssuances = [newIssuance, ...state.issuances];
    if (replace) {
      updatedIssuances = updatedIssuances.map(i =>
        i.id === replace.issuanceId ? { ...i, status: 'replaced' as const, replacedByIssuanceId: id, replaceCondition: replace.condition } : i
      );
      get().recordAudit({
        action: 'REPLACE_ISSUANCE',
        objectType: 'Issuance',
        objectReference: replace.issuanceId,
        details: `Replaced by new issuance ${ref} (old item condition: ${replace.condition})`,
        performedBy: issuanceData.issuedBy
      });
    }

    // Ledger: one Out line per batch (a tracked item leaves by the batch of each serial).
    const issueOut = new Map<string, number>();
    if (serialMove && serialMove.ok) for (const u of serialMove.moved) issueOut.set(u.batchNumber || '', (issueOut.get(u.batchNumber || '') || 0) + 1);
    else if (issuanceData.ppeItemId) issueOut.set(issuanceData.batchNumber || '', issuanceData.quantity);
    set({
      issuances: updatedIssuances,
      ledger: [...state.ledger, ...ledgerLines([...issueOut].map(([bn, q]) => ({
        date: newIssuance.issueDate, docType: 'Issue' as const, reference: ref, documentId: id, ppeItemId: issuanceData.ppeItemId!, locationId: issuanceData.locationId,
        batchNumber: bn, variantKey: issuanceData.variantKey, qty: -q, employeeId: issuanceData.employeeId, holderName: issuanceData.holderName, doneBy: issuanceData.issuedBy, approvedBy: issuanceData.issuedBy,
      })))],
      stockBalances: newBalances,
      batches: newBatches,
      stockMovements: newMovements,
      ...(serialMove && serialMove.ok ? { serialUnits: serialMove.serialUnits, serialEvents: serialMove.serialEvents } : {})
    });

    get().recordAudit({
      action: 'ISSUE_PPE',
      objectType: 'Issuance',
      objectReference: ref,
      after: serialMove && serialMove.ok ? { ...newIssuance, serials: serialMove.moved.map(u => u.serial) } : newIssuance,
      performedBy: issuanceData.issuedBy
    });

    return { success: true, id };
  },

  // Kit Issuance (BD-I468): one or more kits, lines grouped by kit, one transaction, one pair of signatures (G7).
  // Out-of-stock lines are listed as Not issued and no request is created (G8).
  issueKit: (data) => {
    const state0 = get();
    const none = (message: string) => ({ success: false, issuanceIds: [] as string[], notIssued: [] as KitNotIssued[], groupId: '', message });

    let lines: KitLineInput[];
    if (data.lines) {
      lines = data.lines;
    } else {
      const kit = state0.kits.find(k => k.id === data.kitId);
      if (!kit) return none('Kit not found.');
      lines = kit.items
        .filter(ki => !data.selectedItemIds || data.selectedItemIds.includes(ki.ppeItemId))
        .map(ki => ({
          lineId: ki.id, kitId: kit.id, ppeItemId: ki.ppeItemId, qty: ki.qty * data.quantity,
          variantKey: data.itemVariants?.[ki.ppeItemId] || ki.variantKey,
          serialIds: data.itemSerials?.[ki.ppeItemId],
        }));
    }
    if (lines.length === 0) return none('Add at least one line to issue.');

    // A held item is replaced at most once.
    const replaceIds = lines.map(l => l.replaceIssuanceId).filter(Boolean);
    if (new Set(replaceIds).size !== replaceIds.length) return none('The same held item cannot be replaced by two lines.');

    // PPE-058: each unit of a tracked kit line needs its own serial. Check every line before issuing any.
    for (const ln of lines) {
      const ppeItem = state0.ppeItems.find(p => p.id === ln.ppeItemId);
      if (!ppeItem?.serialTracked || ln.held === 'skip') continue;
      const inStock = state0.inStockSerials(ppeItem.id, data.locationId).length;
      const expected = Math.min(ln.qty, inStock);
      const picked = ln.serialIds || [];
      if (expected > 0 && picked.length !== expected) {
        return none(`${ppeItem.itemCode}: pick ${expected} serial number(s), one per unit (${picked.length} picked).`);
      }
      for (const sid of picked) {
        const u = state0.serialUnits.find(s => s.id === sid);
        if (!u || u.ppeItemId !== ppeItem.id || u.status !== 'In Stock' || u.locationId !== data.locationId) {
          return none(`${u?.serial || sid} is not In Stock at this location${u ? ` (${state0.describeSerialLocation(u)})` : ''}.`);
        }
      }
    }

    const snapshot = takeSnapshot(state0);
    const groupId = generateId();
    const issuanceIds: string[] = [];
    const notIssued: KitNotIssued[] = [];

    for (const ln of lines) {
      const state = get();
      const ppeItem = state.ppeItems.find(p => p.id === ln.ppeItemId);
      const skip = (reason: string) => notIssued.push({ lineId: ln.lineId, kitId: ln.kitId, ppeItemId: ln.ppeItemId, reason });
      if (!ppeItem || !ppeItem.active || ppeItem.deletedAt) { skip('Item is inactive or removed'); continue; }

      const gender = state.validateGenderMatch(data.employeeId, ppeItem.id, ln.variantKey);
      if (!gender.valid) { skip(gender.reason || 'Gender mismatch'); continue; }

      const held = state.activeHoldings(data.employeeId, ppeItem.id);
      if (held.length > 0 && ln.held === 'skip') { skip('Already held (skipped)'); continue; }

      // How much of the line can be issued from this location.
      let issueQty: number;
      if (ppeItem.serialTracked) {
        issueQty = (ln.serialIds || []).length;
      } else {
        const bal = state.stockBalances.find(b => b.ppeItemId === ppeItem.id && b.locationId === data.locationId);
        const avail = bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0;
        issueQty = Math.min(ln.qty, avail);
      }
      if (issueQty <= 0) { skip('Out of stock'); continue; }
      if (issueQty < ln.qty) skip(`Partly issued: ${issueQty} of ${ln.qty} (rest out of stock)`);

      // FIFO: oldest batches first; a line that spans two batches becomes two issuances of the same group.
      const chunks: { batchNumber?: string; qty: number }[] = [];
      if (ppeItem.serialTracked) {
        chunks.push({ qty: issueQty });
      } else {
        let left = issueQty;
        const fifo = state.batches
          .filter(b => b.ppeItemId === ppeItem.id && b.locationId === data.locationId && b.availableQty > 0 && b.status === 'Active')
          .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
        for (const b of fifo) {
          if (left <= 0) break;
          const take = Math.min(left, b.availableQty);
          chunks.push({ batchNumber: b.batchNumber, qty: take });
          left -= take;
        }
        if (left > 0) chunks.push({ qty: left }); // stock exists without batch records
      }

      for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        const res = get().issueItem({
          employeeId: data.employeeId,
          kitId: ln.kitId,
          kitGroupId: groupId,
          ppeItemId: ppeItem.id,
          locationId: data.locationId,
          quantity: chunk.qty,
          batchNumber: chunk.batchNumber,
          variantKey: ln.variantKey,
          issueDate: new Date().toISOString(),
          serialIds: ppeItem.serialTracked ? ln.serialIds : undefined,
          storeKeeperSignature: data.storeKeeperSignature,
          receiverSignature: data.receiverSignature,
          issuedBy: data.issuedBy,
          ...(c === 0 && ln.replaceIssuanceId
            ? { replace: { issuanceId: ln.replaceIssuanceId, condition: ln.replaceCondition || 'good', physicalReceiptConfirmed: ln.physicalReceiptConfirmed, serialIds: ln.replaceSerialIds } }
            : {}),
        });
        if (!res.success) {
          set(snapshot); // all lines or nothing
          return none(res.message || 'Kit issue failed.');
        }
        issuanceIds.push(res.id);
      }
    }

    if (issuanceIds.length === 0) {
      return { success: false, issuanceIds, notIssued, groupId, message: 'Nothing was issued: no line had stock.' };
    }
    get().recordAudit({
      action: 'ISSUE_KIT',
      objectType: 'Issuance',
      objectReference: groupId,
      details: `Kit issue to ${data.employeeId}: ${issuanceIds.length} issuance(s), ${notIssued.length} line(s) not issued`,
      after: { issuanceIds, notIssued },
      performedBy: data.issuedBy
    });
    return { success: true, issuanceIds, notIssued, groupId };
  },

  // Multi-line Loan Issuance (PPE-036, PPE-041, BD-I470)
  issueLoan: ({ holderName, holderType, companyName, contactNumber, nationalId, hostEmployeeId, locationId, expectedReturnDate, items, storeKeeperSignature, receiverSignature, issuedBy }) => {
    const state = get();
    const fail = (message: string) => ({ success: false, reference: '', message });
    if (!holderName?.trim()) return fail('Recipient name is required.');
    if (!companyName?.trim()) return fail('Recipient company is required.');
    if (!contactNumber?.trim()) return fail('Recipient phone is required: it is used to call for the return.');
    if (!hostEmployeeId) return fail('Host employee is required.');
    if (!expectedReturnDate) return fail('Expected return date is required.');
    if (!storeKeeperSignature || !receiverSignature) return fail('Both signatures are required: Store Keeper and recipient.');
    if (items.length === 0) return fail('Add at least one item line.');

    // Stock check for every line (several lines of one item share the same stock).
    const lineLoc = (it: { locationId?: string }) => it.locationId || locationId;
    const wanted = new Map<string, number>();
    for (const it of items) {
      const item = state.ppeItems.find(p => p.id === it.ppeItemId);
      if (!item || !item.active || item.deletedAt) return fail(`${item?.itemCode || it.ppeItemId} is inactive or removed.`);
      if (item.serialTracked) continue;
      if (!(it.quantity > 0)) return fail(`${item.itemCode}: quantity must be above zero.`);
      const key = `${item.id}|${lineLoc(it)}`;
      wanted.set(key, (wanted.get(key) || 0) + it.quantity);
    }
    for (const [key, qty] of wanted) {
      const [itemId, lineLocationId] = key.split('|');
      const bal = state.stockBalances.find(b => b.ppeItemId === itemId && b.locationId === lineLocationId);
      const avail = bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0;
      if (avail < qty) return fail(`Insufficient stock for ${state.ppeItems.find(p => p.id === itemId)?.itemCode} at this location (Available: ${avail}, Requested: ${qty}).`);
    }

    const loanId = generateId();
    const ref = `LN-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;

    // PPE-058: tracked lines loan picked serials (On Loan to the borrower). All lines or nothing.
    let serialUnits = state.serialUnits;
    let serialEvents = state.serialEvents;
    const movedByLine: SerialUnit[][] = [];
    items = items.map(it => ({ ...it })); // never mutate the caller's lines
    for (const it of items) {
      const item = state.ppeItems.find(p => p.id === it.ppeItemId);
      if (!item?.serialTracked) { movedByLine.push([]); continue; }
      const res = moveSerialUnits(serialUnits, serialEvents, {
        ppeItemId: item.id, serialIds: it.serialIds || [],
        expect: { status: 'In Stock', locationId: lineLoc(it) },
        to: { status: 'On Loan', holderName: companyName ? `${holderName} (${companyName})` : holderName, holderIssuanceId: loanId },
        eventTypes: ['Loan'], userId: issuedBy, reference: ref,
      }, state.describeSerialLocation);
      if (!res.ok) return { success: false, reference: '', message: `${item.itemCode}: ${res.message}` };
      serialUnits = res.serialUnits;
      serialEvents = res.serialEvents;
      movedByLine.push(res.moved);
      it.quantity = (it.serialIds || []).length;
    }

    let newBalances = [...state.stockBalances];
    let newBatches = [...state.batches];
    let newMovements = [...state.stockMovements];
    const lineBatches: (string | undefined)[] = [];

    for (const it of items) {
      // Deduct from stock balances
      const itLoc = lineLoc(it);
      const balIdx = newBalances.findIndex(b => b.ppeItemId === it.ppeItemId && b.locationId === itLoc);
      if (balIdx >= 0) {
        newBalances[balIdx] = { ...newBalances[balIdx], quantityOnHand: Math.max(0, newBalances[balIdx].quantityOnHand - it.quantity) };
      }

      // Tracked line: deduct the batch of each picked serial
      const lineIdx = items.indexOf(it);
      if (movedByLine[lineIdx].length > 0) {
        newBatches = deductSerialBatches(newBatches, movedByLine[lineIdx], itLoc);
      }

      // Deduct from FIFO batch
      let batchToDeduct = movedByLine[lineIdx].length > 0 ? undefined : it.batchNumber;
      if (!batchToDeduct && movedByLine[lineIdx].length === 0) {
        const foundBatch = newBatches
          .filter(b => b.ppeItemId === it.ppeItemId && b.locationId === itLoc && b.availableQty >= it.quantity && b.status === 'Active')
          .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0];
        batchToDeduct = foundBatch?.batchNumber;
      }
      lineBatches.push(batchToDeduct);
      if (batchToDeduct) {
        const batchIdx = newBatches.findIndex(b => b.batchNumber === batchToDeduct && b.ppeItemId === it.ppeItemId && b.locationId === itLoc);
        if (batchIdx >= 0) {
          const updatedAvail = Math.max(0, newBatches[batchIdx].availableQty - it.quantity);
          newBatches[batchIdx] = {
            ...newBatches[batchIdx],
            availableQty: updatedAvail,
            status: updatedAvail <= 0 ? 'Depleted' : 'Active'
          };
        }
      }

      newMovements.push({
        id: generateId(),
        type: 'out',
        ppeItemId: it.ppeItemId,
        locationId: itLoc,
        quantity: it.quantity,
        reason: `Temporary custody loan to ${holderName} (${companyName || holderType})`,
        reference: ref,
        createdBy: issuedBy,
        createdAt: new Date().toISOString()
      });
    }

    const lineItems: LoanLineItem[] = items.map((it, i) => ({
      id: generateId(),
      ppeItemId: it.ppeItemId,
      quantity: it.quantity,
      returnedQty: 0,
      status: 'open' as const,
      batchNumber: lineBatches[i],
      locationId: lineLoc(it),
      ...(movedByLine[i].length ? { serialIds: movedByLine[i].map(u => u.id), returnedSerialIds: [] } : {})
    }));
    const totalQty = items.reduce((sum, it) => sum + it.quantity, 0);

    const newLoanIssuance: Issuance = {
      id: loanId,
      reference: ref,
      holderName,
      holderType,
      companyName,
      contactNumber,
      nationalId: nationalId || undefined,
      hostEmployeeId, // reference only: custody is on the recipient
      locationId,
      quantity: totalQty,
      issuedQuantity: totalQty,
      ppeItemId: items[0]?.ppeItemId,
      batchNumber: items[0]?.batchNumber,
      issueDate: new Date().toISOString(),
      expectedReturnDate,
      storeKeeperSignature,
      receiverSignature,
      status: 'issued',
      isLoan: true,
      issuedBy,
      lines: lineItems
    };

    const loanLedger: LedgerInput[] = [];
    items.forEach((it, i) => {
      const where = it.locationId || locationId;
      if (movedByLine[i].length > 0) {
        const per = new Map<string, number>();
        for (const u of movedByLine[i]) per.set(u.batchNumber || '', (per.get(u.batchNumber || '') || 0) + 1);
        per.forEach((q, bn) => loanLedger.push({ date: newLoanIssuance.issueDate, docType: 'Loan', reference: ref, documentId: loanId, ppeItemId: it.ppeItemId, locationId: where, batchNumber: bn, qty: -q, holderName, doneBy: issuedBy, approvedBy: issuedBy }));
      } else loanLedger.push({ date: newLoanIssuance.issueDate, docType: 'Loan', reference: ref, documentId: loanId, ppeItemId: it.ppeItemId, locationId: where, batchNumber: lineBatches[i], qty: -it.quantity, holderName, doneBy: issuedBy, approvedBy: issuedBy });
    });
    set({
      issuances: [newLoanIssuance, ...state.issuances],
      ledger: [...state.ledger, ...ledgerLines(loanLedger)],
      stockBalances: newBalances,
      batches: newBatches,
      stockMovements: newMovements,
      serialUnits,
      serialEvents
    });

    get().recordAudit({
      action: 'ISSUE_LOAN',
      objectType: 'Issuance',
      objectReference: ref,
      details: `Issued temporary custody loan to ${holderName} (${companyName || holderType}) with ${items.length} line items`,
      performedBy: issuedBy
    });

    return { success: true, reference: ref, id: loanId };
  },

  // Multi-line Loan Return (PPE-037, BD-I471, Rule G6, PPE-038)
  returnLoan: ({ loanId, returnedLines, storeKeeperSignature, receiverSignature, returnedBy }) => {
    const state = get();
    const loan = state.issuances.find(i => i.id === loanId);
    if (!loan || loan.status === 'returned') {
      return { success: false, message: 'Loan not found or already closed.' };
    }
    if (!storeKeeperSignature || !receiverSignature) {
      return { success: false, message: 'Both signatures are required to return a loan (Store Keeper and recipient), also for Lost.' };
    }

    const updatedLines = loan.lines ? [...loan.lines] : [];
    let newBalances = [...state.stockBalances];
    let newBatches = [...state.batches];
    let newScraps = [...state.scrapEntries];
    let newMovements = [...state.stockMovements];
    const newReturns: IssuanceReturn[] = [];
    const retLedger: LedgerInput[] = [];
    const ref = loan.reference || loan.id;
    const originOf = (line: LoanLineItem) => line.locationId || loan.locationId;

    // Validate every line before changing anything.
    for (const ret of returnedLines) {
      const line = updatedLines.find(l => l.id === ret.lineId);
      if (!line) return { success: false, message: 'A returned line does not belong to this loan.' };
      const outstanding = line.quantity - (line.returnedQty || 0);
      const item = state.ppeItems.find(p => p.id === line.ppeItemId);
      if (!item?.serialTracked && (ret.quantity <= 0 || ret.quantity > outstanding)) {
        return { success: false, message: `${item?.itemCode || 'Item'}: return between 1 and ${outstanding} unit(s).` };
      }
      const lineOrigin = state.locations.find(l => l.id === originOf(line));
      if (ret.condition === 'good' && !findSiteLocation(state.locations, originOf(line), 'Used')) return { success: false, message: missingSiteLocationMessage('Used', lineOrigin) };
      if ((ret.condition === 'damaged' || ret.condition === 'worn_out') && !findSiteLocation(state.locations, originOf(line), 'Scrap')) return { success: false, message: missingSiteLocationMessage('Scrap', lineOrigin) };
    }

    // PPE-058: tracked lines return the exact serials the borrower holds.
    let serialUnits = state.serialUnits;
    let serialEvents = state.serialEvents;
    const returnedSerialsByLine = new Map<string, string[]>();
    returnedLines = returnedLines.map(r => ({ ...r }));
    for (const ret of returnedLines) {
      const line = updatedLines.find(l => l.id === ret.lineId);
      const item = line && state.ppeItems.find(p => p.id === line.ppeItemId);
      if (!line || !item?.serialTracked) continue;
      const ids = ret.serialIds || [];
      if (ids.length === 0) return { success: false, message: `${item.itemCode}: pick or scan the returned serial numbers.` };
      for (const sid of ids) {
        const u = serialUnits.find(s => s.id === sid);
        if (!u) return { success: false, message: `Serial ${sid} does not exist.` };
        if (!line.serialIds?.includes(sid) || line.returnedSerialIds?.includes(sid)) {
          return { success: false, message: `${u.serial} is not held by this borrower. ${state.describeSerialLocation(u)}.` };
        }
      }
      const target = serialReturnTarget(ret.condition, findSiteLocation(state.locations, originOf(line), 'Used')?.id || '', findSiteLocation(state.locations, originOf(line), 'Scrap')?.id || '', true, loanLineRemaining(line, state.batches, originOf(line)));
      const res = moveSerialUnits(serialUnits, serialEvents, {
        ppeItemId: item.id, serialIds: ids,
        expect: { status: 'On Loan', holderIssuanceId: loanId },
        to: target.to, eventTypes: ['Loan return', ...target.extraEvents],
        userId: returnedBy, reference: ref, note: `Condition: ${ret.condition}`,
      }, state.describeSerialLocation);
      if (!res.ok) return { success: false, message: res.message };
      serialUnits = res.serialUnits;
      serialEvents = res.serialEvents;
      ret.quantity = ids.length;
      returnedSerialsByLine.set(line.id, ids);
    }

    for (const ret of returnedLines) {
      const lineIdx = updatedLines.findIndex(l => l.id === ret.lineId);
      const currentLine = updatedLines[lineIdx];
      const newReturned = (currentLine.returnedQty || 0) + ret.quantity;
      const isLineClosed = newReturned >= currentLine.quantity;

      updatedLines[lineIdx] = {
        ...currentLine,
        returnedQty: newReturned,
        condition: ret.condition,
        status: isLineClosed ? 'returned' : 'open',
        ...(returnedSerialsByLine.has(currentLine.id)
          ? { returnedSerialIds: [...(currentLine.returnedSerialIds || []), ...returnedSerialsByLine.get(currentLine.id)!] }
          : {})
      };

      // Condition routing (Rule G6): Good -> Used of the same site as Reused; Damaged / Worn Out -> Scrap; Lost -> no movement.
      const item = state.ppeItems.find(p => p.id === currentLine.ppeItemId);
      const routed = applyReturnStock({
        locations: state.locations, stockBalances: newBalances, batches: newBatches, stockMovements: newMovements, scrapEntries: newScraps,
        ppeItemId: currentLine.ppeItemId, quantity: ret.quantity, condition: ret.condition, physicallyReceived: true,
        originLocationId: originOf(currentLine), originBatchNumber: currentLine.batchNumber,
        remainingDays: loanLineRemaining(currentLine, state.batches, originOf(currentLine)),
        tracked: !!item?.serialTracked, reference: ref, relatedId: loan.id, userId: returnedBy, label: 'Loan line returned',
      });
      if (routed.ok === false) return { success: false, message: routed.message };
      newBalances = routed.stockBalances;
      newBatches = routed.batches;
      newMovements = routed.stockMovements;
      newScraps = routed.scrapEntries;
      for (const m of routed.moves) retLedger.push({ docType: 'Return', reference: ref, documentId: loan.id, ppeItemId: currentLine.ppeItemId, locationId: m.locationId, batchNumber: m.batchNumber, qty: m.qty, holderName: loan.holderName, doneBy: returnedBy, approvedBy: returnedBy });

      newReturns.push({
        id: generateId(),
        issuanceId: loan.id,
        lineId: ret.lineId,
        ppeItemId: currentLine.ppeItemId,
        locationId: originOf(currentLine),
        quantity: ret.quantity,
        condition: ret.condition,
        physicalReceiptConfirmed: ret.condition !== 'lost',
        autoScrapped: ret.condition === 'damaged' || ret.condition === 'worn_out',
        storeKeeperSignature,
        employeeSignature: receiverSignature,
        returnedBy,
        returnDate: new Date().toISOString()
      });
    }

    const allLinesClosed = updatedLines.length > 0 && updatedLines.every(l => l.status === 'returned' || (l.returnedQty || 0) >= l.quantity);

    set({
      issuances: state.issuances.map(i => i.id === loanId ? {
        ...i,
        lines: updatedLines,
        quantity: updatedLines.reduce((sum, l) => sum + Math.max(0, l.quantity - (l.returnedQty || 0)), 0) || i.quantity,
        status: allLinesClosed ? 'returned' as const : 'issued' as const
      } : i),
      stockBalances: newBalances,
      batches: newBatches,
      scrapEntries: newScraps,
      stockMovements: newMovements,
      ledger: [...state.ledger, ...ledgerLines(retLedger)],
      issuanceReturns: [...newReturns, ...state.issuanceReturns],
      serialUnits,
      serialEvents
    });

    const lostLines = returnedLines.filter(r => r.condition === 'lost').length;
    get().recordAudit({
      action: 'RETURN_LOAN',
      objectType: 'Issuance',
      objectReference: ref,
      details: `Loan items returned (${returnedLines.length} line(s)). Status: ${allLinesClosed ? 'Closed' : 'Partially Returned'}.` +
        (lostLines ? ` ${lostLines} line(s) closed as Lost, recorded against the recipient ${loan.holderName || ''}${loan.companyName ? ` (${loan.companyName})` : ''}, not the host.` : ''),
      performedBy: returnedBy
    });

    return { success: true };
  },

  // PPE Returns (PPE-038, BD-I472) with Condition Routing (G6)
  returnItem: (issuanceId, condition, physicalReceiptConfirmed, returnedBy, options) => {
    const state = get();
    const issuance = state.issuances.find(i => i.id === issuanceId);
    if (!issuance || (issuance.status !== 'issued' && issuance.status !== 'partially_returned')) {
      return { success: false, message: 'Issuance not found or already closed.' };
    }

    if (!options?.storeKeeperSignature || !options?.employeeSignature) {
      return { success: false, message: 'Both signatures are required to return an item (Store Keeper and employee), also for Lost.' };
    }
    let returnQty = (options?.quantity && options.quantity > 0) ? Math.min(options.quantity, issuance.quantity) : issuance.quantity;
    const isDamagedOrWornOut = condition === 'damaged' || condition === 'worn_out';
    if (isDamagedOrWornOut && !physicalReceiptConfirmed) {
      return { success: false, message: 'Physical receipt must be confirmed for damaged or worn out items (PPE-038).' };
    }
    const usedLoc = findSiteLocation(state.locations, issuance.locationId, 'Used');
    const scrapLoc = findSiteLocation(state.locations, issuance.locationId, 'Scrap');
    const origin = state.locations.find(l => l.id === issuance.locationId);
    if (condition === 'good' && !usedLoc) return { success: false, message: missingSiteLocationMessage('Used', origin) };
    if (isDamagedOrWornOut && !scrapLoc) return { success: false, message: missingSiteLocationMessage('Scrap', origin) };

    const remainingDays = remainingLifespanDays(issuance.expectedReplacementDate);

    // PPE-058: a tracked item returns the exact serials the employee holds on this issuance.
    const item = state.ppeItems.find(p => p.id === issuance.ppeItemId);
    let serialMove: ReturnType<typeof moveSerialUnits> | null = null;
    if (item?.serialTracked && issuance.serialIds?.length) {
      const ids = options?.serialIds || [];
      if (ids.length === 0) return { success: false, message: 'Pick or scan the returned serial numbers.' };
      for (const sid of ids) {
        const u = state.serialUnits.find(s => s.id === sid);
        if (!u) return { success: false, message: `Serial ${sid} does not exist.` };
        if (!issuance.serialIds.includes(sid) || issuance.returnedSerialIds?.includes(sid) || u.holderIssuanceId !== issuanceId) {
          return { success: false, message: `${u.serial} is not held by this employee on this issuance. ${state.describeSerialLocation(u)}.` };
        }
      }
      const target = serialReturnTarget(condition, usedLoc?.id || '', scrapLoc?.id || '', physicalReceiptConfirmed, remainingDays);
      serialMove = moveSerialUnits(state.serialUnits, state.serialEvents, {
        ppeItemId: item.id, serialIds: ids,
        expect: { status: 'Issued', holderIssuanceId: issuanceId },
        to: target.to, eventTypes: ['Return', ...target.extraEvents],
        userId: returnedBy, reference: issuance.reference || issuance.id, note: `Condition: ${condition}`,
      }, state.describeSerialLocation);
      if (!serialMove.ok) return { success: false, message: serialMove.message };
      returnQty = ids.length;
    }

    const ref = issuance.reference || issuance.id;
    const routed = issuance.ppeItemId
      ? applyReturnStock({
          locations: state.locations, stockBalances: state.stockBalances, batches: state.batches, stockMovements: state.stockMovements, scrapEntries: state.scrapEntries,
          ppeItemId: issuance.ppeItemId, quantity: returnQty, condition, physicallyReceived: physicalReceiptConfirmed,
          originLocationId: issuance.locationId, originBatchNumber: issuance.batchNumber, remainingDays,
          tracked: !!item?.serialTracked, reference: ref, relatedId: issuance.id, userId: returnedBy, label: 'Return',
        })
      : null;
    if (routed && routed.ok === false) return { success: false, message: routed.message };

    const autoScrapped = isDamagedOrWornOut && physicalReceiptConfirmed;
    const newReturn: IssuanceReturn = {
      id: generateId(),
      issuanceId,
      ppeItemId: issuance.ppeItemId,
      locationId: issuance.locationId,
      quantity: returnQty,
      condition,
      physicalReceiptConfirmed,
      autoScrapped,
      storeKeeperSignature: options?.storeKeeperSignature,
      employeeSignature: options?.employeeSignature,
      returnedBy,
      returnDate: new Date().toISOString()
    };

    const remainingQty = issuance.quantity - returnQty;
    const isFullyReturned = remainingQty <= 0;

    set({
      issuances: state.issuances.map(i => i.id === issuanceId ? {
        ...i,
        issuedQuantity: i.issuedQuantity ?? i.quantity,
        quantity: remainingQty > 0 ? remainingQty : i.quantity,
        status: isFullyReturned ? (condition === 'lost' ? ('lost' as const) : ('returned' as const)) : ('partially_returned' as const),
        ...(isFullyReturned && condition === 'lost' ? { closedAs: 'lost' as const } : {}),
        ...(serialMove && serialMove.ok
          ? { returnedSerialIds: [...(i.returnedSerialIds || []), ...serialMove.moved.map(u => u.id)] }
          : {})
      } : i),
      issuanceReturns: [newReturn, ...state.issuanceReturns],
      ...(routed && routed.ok && issuance.ppeItemId
        ? { ledger: [...state.ledger, ...ledgerLines(routed.moves.map(m => ({ docType: 'Return' as const, reference: ref, documentId: issuance.id, ppeItemId: issuance.ppeItemId!, locationId: m.locationId, batchNumber: m.batchNumber, qty: m.qty, employeeId: issuance.employeeId, doneBy: returnedBy, approvedBy: returnedBy })))] }
        : {}),
      ...(routed && routed.ok
        ? { stockBalances: routed.stockBalances, batches: routed.batches, stockMovements: routed.stockMovements, scrapEntries: routed.scrapEntries }
        : {}),
      ...(serialMove && serialMove.ok ? { serialUnits: serialMove.serialUnits, serialEvents: serialMove.serialEvents } : {})
    });

    get().recordAudit({
      action: condition === 'lost' ? 'RETURN_PPE_LOST' : 'RETURN_PPE',
      objectType: 'Issuance',
      objectReference: ref,
      details: `Returned ${returnQty} unit(s) with condition ${condition}. ${isFullyReturned ? (condition === 'lost' ? 'Closed as Lost, no stock movement.' : 'Fully returned.') : `Remaining: ${remainingQty}`}` +
        (serialMove && serialMove.ok ? ` Serials: ${serialMove.moved.map(u => `${u.serial} -> ${u.status}`).join(', ')}` : ''),
      performedBy: returnedBy
    });
    return { success: true };
  },

  // Scrap Reversal (PPE-039)
  reverseScrap: (id, reason, reversedBy) => {
    const state = get();
    const scrap = state.scrapEntries.find(s => s.id === id);
    if (!scrap || scrap.reversed) return;

    const usedLoc = findSiteLocation(state.locations, scrap.locationId, 'Used') || state.locations.find(l => isUsedLoc(l)) || state.locations[0];
    let newBalances = [...state.stockBalances];

    // Deduct from scrap location
    const scrapBalIdx = newBalances.findIndex(b => b.ppeItemId === scrap.ppeItemId && b.locationId === scrap.locationId);
    if (scrapBalIdx >= 0) {
      newBalances[scrapBalIdx] = { ...newBalances[scrapBalIdx], quantityOnHand: Math.max(0, newBalances[scrapBalIdx].quantityOnHand - scrap.quantity) };
    }

    // Add back to Used location
    const usedBalIdx = newBalances.findIndex(b => b.ppeItemId === scrap.ppeItemId && b.locationId === usedLoc.id);
    if (usedBalIdx >= 0) {
      newBalances[usedBalIdx] = { ...newBalances[usedBalIdx], quantityOnHand: newBalances[usedBalIdx].quantityOnHand + scrap.quantity };
    } else {
      newBalances.push({ id: generateId(), ppeItemId: scrap.ppeItemId, locationId: usedLoc.id, quantityOnHand: scrap.quantity, quarantinedOnHand: 0 });
    }

    set({
      scrapEntries: state.scrapEntries.map(s => s.id === id ? {
        ...s,
        reversed: true,
        reversalReason: reason,
        reversedBy,
        reversedAt: new Date().toISOString()
      } : s),
      ledger: [...state.ledger, ...ledgerLines([
        { docType: 'Scrap Reversal', reference: `SCRAP-REV-${id}`, ppeItemId: scrap.ppeItemId, locationId: scrap.locationId, qty: -scrap.quantity, doneBy: reversedBy, approvedBy: reversedBy },
        { docType: 'Scrap Reversal', reference: `SCRAP-REV-${id}`, ppeItemId: scrap.ppeItemId, locationId: usedLoc.id, qty: scrap.quantity, doneBy: reversedBy, approvedBy: reversedBy },
      ])],
      stockBalances: newBalances
    });

    get().recordAudit({
      action: 'REVERSE_SCRAP',
      objectType: 'ScrapEntry',
      objectReference: id,
      details: `Reversed scrap entry: ${reason}`,
      performedBy: reversedBy,
      reason
    });
  },

  // Employee Lifecycle (G12)
  setEmployeeStatus: (employeeId, status, byId) => {
    const state = get();
    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    set({
      employees: state.employees.map(e => e.id === employeeId ? {
        ...e,
        status,
        active: status === 'Active'
      } : e)
    });

    get().recordAudit({
      action: `EMPLOYEE_LIFECYCLE_${status.toUpperCase()}`,
      objectType: 'Employee',
      objectReference: emp.employeeCode,
      details: `Status set to ${status}`,
      performedBy: byId
    });
  },

  // Historical Import (PPE-044) - Zero Stock Deduction
  importHistoricalIssuances: (imported, byId) => {
    const newIssuances: Issuance[] = imported.map(item => ({
      id: generateId(),
      reference: item.reference || `HIST-${Date.now().toString().slice(-6)}`,
      employeeId: item.employeeId,
      ppeItemId: item.ppeItemId,
      locationId: item.locationId || get().locations[0]?.id || 'loc-1',
      quantity: item.quantity || 1,
      issuedQuantity: item.quantity || 1,
      batchNumber: item.batchNumber || 'HISTORICAL',
      issueDate: item.issueDate || new Date().toISOString(),
      expectedReplacementDate: item.expectedReplacementDate,
      status: item.status || 'issued',
      isHistorical: true,
      issuedBy: byId
    }));

    set((state) => ({
      issuances: [...newIssuances, ...state.issuances]
    }));

    get().recordAudit({
      action: 'HISTORICAL_IMPORT',
      objectType: 'Issuance',
      objectReference: `Batch of ${newIssuances.length}`,
      details: `Imported ${newIssuances.length} historical issuance records with zero stock deduction`,
      performedBy: byId
    });

    return { count: newIssuances.length };
  },

  // Module Settings (PPE-050)
  updateModuleSettings: (settings) => {
    set((state) => {
      const merged = { ...state.moduleSettings, ...settings };
      return { moduleSettings: merged, expirySettings: merged };
    });
    get().recordAudit({
      action: 'UPDATE_MODULE_SETTINGS',
      objectType: 'Settings',
      objectReference: 'GLOBAL',
      after: settings
    });
  },

  updateExpirySettings: (settings) => {
    get().updateModuleSettings(settings);
  }
}));

export const useStore = usePPEStore;
