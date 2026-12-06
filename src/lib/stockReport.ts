/**
 * Stock Balance report, balance as of a past date and Stock Card (Stock Report stories 1 to 3).
 * Pure functions over the store data. Everything comes from the ledger, so the live report, a past date and the Stock Card agree.
 */
import { differenceInCalendarDays, endOfDay } from 'date-fns';
import {
  Attribute, Batch, Employee, ItemGroup, LedgerLine, Location, ModuleSettings, OpeningBalance, PPEItem, ReportFilters, SerialUnit, StockAdjustment,
} from '../types';

export interface ReportState {
  ledger: LedgerLine[];
  batches: Batch[];
  ppeItems: PPEItem[];
  itemGroups: ItemGroup[];
  attributes: Attribute[];
  locations: Location[];
  stockAdjustments: StockAdjustment[];
  openingBalances: OpeningBalance[];
  serialUnits: SerialUnit[];
  moduleSettings: ModuleSettings;
  employees?: Employee[];
}

export const FLAGS = ['Expired', 'Expiring Soon', 'Below Min', 'Zero Stock', 'Slow Moving'] as const;
export type Flag = typeof FLAGS[number];

export const defaultFilters = (): ReportFilters => ({
  locationIds: [], locationTypes: [], includeScrap: false, itemGroupIds: [], itemIds: [], attributeValueIds: [],
  batchNo: '', expiryTo: '', flags: [], groupBy: 'item', includeZero: false,
});

/** Permission View Stock Value: Admin and HSE Supervisor by default, or set on the employee. */
export const canViewStockValue = (u: Employee) => u.canViewStockValue ?? (u.role === 'Admin' || u.role === 'HSE Supervisor');

/** Roles that may open the reports. */
export const canOpenStockReports = (u: Employee) => u.role === 'Admin' || u.role === 'HSE Supervisor' || u.role === 'Store Keeper';

/** A Store Keeper sees assigned locations only: in the filter, the rows and the totals. */
export function scopedLocations(locations: Location[], user: Employee): Location[] {
  const live = locations.filter(l => !l.deletedAt);
  return user.role === 'Store Keeper' ? live.filter(l => l.assignedStoreKeeperIds?.includes(user.id)) : live;
}

const isScrap = (l?: Location) => !!l && (l.stockCondition === 'Scrap' || l.locationType === 'Scrap');

export interface ReportLine {
  key: string;
  ppeItemId: string;
  itemCode: string;
  itemName: string;
  itemGroup: string;
  category: string;
  riskCategory: string;
  attributes: Record<string, string>; // attribute name -> value
  variantKey: string;
  locationId: string;
  location: string;
  locationType: string;
  batchNo: string;
  expiryDate?: string;
  daysToExpiry?: number;
  onHand: number;
  pendingIn: number;
  pendingOut: number;
  unitCost?: number;
  totalValue?: number;
  minLevel?: number;
  flags: Flag[];
  overCapacity: boolean;
  remainingLifespanDays?: number;
  lastIssueDate?: string;
  serials: { id: string; serial: string }[];
}

export interface ReportKpis { totalValue: number | null; itemsBelowMin: number; batchesExpiringSoon: number; expiredBatches: number }

export interface BalanceReport {
  lines: ReportLine[];
  kpis: ReportKpis;
  asOf: string; // yyyy-MM-dd
  isPast: boolean;
  showValue: boolean;
  attributeNames: string[]; // one column per attribute
  locationIds: string[]; // locations in scope after filters
}

export type AsOfCheck = { ok: true } | { ok: false; message: string };

/** The earliest ledger date: the go-live date. */
export function goLiveDate(ledger: LedgerLine[]): string {
  return ledger.reduce((min, l) => (l.date < min ? l.date : min), ledger[0]?.date || new Date().toISOString()).slice(0, 10);
}

export function checkAsOf(asOf: string, ledger: LedgerLine[], now = new Date()): AsOfCheck {
  const today = now.toISOString().slice(0, 10);
  if (asOf > today) return { ok: false, message: 'The As-of date cannot be in the future.' };
  const live = goLiveDate(ledger);
  if (asOf < live) return { ok: false, message: `Before go-live. The system started on ${live}.` };
  return { ok: true };
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

export function buildStockBalance(s: ReportState, user: Employee, f: ReportFilters, asOfDate?: string, now = new Date()): BalanceReport {
  const today = ymd(now);
  const asOf = asOfDate || today;
  const isPast = asOf < today;
  const cutoff = isPast ? endOfDay(new Date(asOf + 'T12:00:00')).toISOString() : '9999';
  const settings = s.moduleSettings;
  const soonDays = settings.expiringSoonDays ?? 30;
  const slowDays = settings.slowMovingDays ?? 90;
  const showValue = canViewStockValue(user);
  const refDay = new Date(asOf + 'T00:00:00');

  // locations in scope
  const mine = scopedLocations(s.locations, user);
  const inScope = mine.filter(l => {
    if (f.locationIds.length && !f.locationIds.includes(l.id)) return false;
    if (isScrap(l) && !f.includeScrap) return false;
    if (f.locationTypes.length && !f.locationTypes.includes(l.stockCondition)) return false;
    return true;
  });
  const locById = new Map(inScope.map(l => [l.id, l]));
  const attrs = s.attributes.filter(a => a.active && !a.deletedAt).sort((a, b) => a.code.localeCompare(b.code));
  const valueText = new Map<string, string>();
  for (const a of s.attributes) for (const v of a.values) valueText.set(v.id, v.value);

  // ledger sums per item / location / batch / variant, up to the end of the as-of day
  type Acc = { ppeItemId: string; locationId: string; batchNo: string; variantKey: string; onHand: number };
  const acc = new Map<string, Acc>();
  const lastIssue = new Map<string, string>();
  for (const l of s.ledger) {
    if (l.date > cutoff) continue;
    if (!locById.has(l.locationId)) continue;
    const k = `${l.ppeItemId}|${l.locationId}|${l.batchNumber}|${l.variantKey || ''}`;
    const a = acc.get(k) || { ppeItemId: l.ppeItemId, locationId: l.locationId, batchNo: l.batchNumber, variantKey: l.variantKey || '', onHand: 0 };
    a.onHand += l.qtyIn - l.qtyOut;
    acc.set(k, a);
    if (l.docType === 'Issue') {
      const ik = `${l.ppeItemId}|${l.locationId}`;
      if ((lastIssue.get(ik) || '') < l.date) lastIssue.set(ik, l.date);
    }
  }

  // pending documents (live report only)
  const pendIn = new Map<string, number>();
  const pendOut = new Map<string, number>();
  if (!isPast) {
    const add = (m: Map<string, number>, item: string, loc: string, batch: string, q: number) => m.set(`${item}|${loc}|${batch}`, (m.get(`${item}|${loc}|${batch}`) || 0) + q);
    for (const ob of s.openingBalances) {
      if (ob.status !== 'Pending Approval' || ob.receiptType !== 'Goods Receipt') continue;
      for (const l of ob.lines) add(pendIn, l.ppeItemId, ob.locationId, l.batchNumber, l.quantity);
    }
    for (const a of s.stockAdjustments) {
      if (a.status !== 'pending' || a.type === 'COUNT') continue;
      if (a.type === 'IN') add(pendIn, a.ppeItemId, a.locationId, a.batchNumber, Math.abs(a.quantityDelta));
      else add(pendOut, a.ppeItemId, a.locationId, a.batchNumber, Math.abs(a.quantityDelta));
    }
  }

  // zero-stock rows for linked items
  if (f.includeZero) {
    for (const item of s.ppeItems) {
      if (!item.active || item.deletedAt) continue;
      for (const lid of item.locationIds) {
        if (!locById.has(lid)) continue;
        const has = [...acc.values()].some(a => a.ppeItemId === item.id && a.locationId === lid);
        if (!has) acc.set(`${item.id}|${lid}||`, { ppeItemId: item.id, locationId: lid, batchNo: '', variantKey: '', onHand: 0 });
      }
    }
  }

  // on hand per item and location (for Below Min and Over Capacity)
  const itemLoc = new Map<string, number>();
  const locTotal = new Map<string, number>();
  for (const a of acc.values()) {
    itemLoc.set(`${a.ppeItemId}|${a.locationId}`, (itemLoc.get(`${a.ppeItemId}|${a.locationId}`) || 0) + a.onHand);
    locTotal.set(a.locationId, (locTotal.get(a.locationId) || 0) + a.onHand);
  }

  const lines: ReportLine[] = [];
  for (const a of acc.values()) {
    const item = s.ppeItems.find(p => p.id === a.ppeItemId);
    const loc = locById.get(a.locationId);
    if (!item || !loc) continue;
    if (a.onHand === 0 && !f.includeZero) continue;
    if (f.itemIds.length && !f.itemIds.includes(item.id)) continue;
    if (f.itemGroupIds.length && !f.itemGroupIds.includes(item.itemGroupId)) continue;
    if (f.batchNo && !a.batchNo.toLowerCase().includes(f.batchNo.toLowerCase())) continue;
    if (f.attributeValueIds.length) {
      const parts = a.variantKey.split(' / ');
      if (!f.attributeValueIds.every(id => parts.includes(valueText.get(id) || '\u0000'))) continue;
    }
    const batch = a.batchNo ? s.batches.find(b => b.batchNumber === a.batchNo && b.ppeItemId === a.ppeItemId && b.locationId === a.locationId) : undefined;
    if (f.expiryTo && (!batch || batch.expiryDate.slice(0, 10) > f.expiryTo)) continue;

    const group = s.itemGroups.find(g => g.id === item.itemGroupId);
    const attrValues: Record<string, string> = {};
    const parts = a.variantKey ? a.variantKey.split(' / ') : [];
    (group?.attributeIds || []).forEach((aid, i) => {
      const name = s.attributes.find(x => x.id === aid)?.name;
      if (name && parts[i]) attrValues[name] = parts[i];
    });

    const minLevel = item.locationReorderLevels?.find(r => r.locationId === a.locationId)?.reorderLevel ?? item.reorderLevel;
    const days = batch ? differenceInCalendarDays(new Date(batch.expiryDate), refDay) : undefined;
    const flags: Flag[] = [];
    if (batch && a.onHand > 0 && days! < 0) flags.push('Expired');
    else if (batch && a.onHand > 0 && days! <= soonDays) flags.push('Expiring Soon');
    const ilTotal = itemLoc.get(`${a.ppeItemId}|${a.locationId}`) || 0;
    if (minLevel > 0 && ilTotal < minLevel) flags.push('Below Min'); // hidden where no Min Level is set
    if (a.onHand === 0) flags.push('Zero Stock');
    const li = lastIssue.get(`${a.ppeItemId}|${a.locationId}`);
    if (a.onHand > 0 && (!li || differenceInCalendarDays(refDay, new Date(li)) > slowDays)) flags.push('Slow Moving');

    const cost = batch?.costPerUnit;
    const pk = `${a.ppeItemId}|${a.locationId}|${a.batchNo}`;
    lines.push({
      key: `${pk}|${a.variantKey}`,
      ppeItemId: item.id, itemCode: item.itemCode, itemName: item.name, itemGroup: group?.name || '-', category: item.category, riskCategory: item.riskCategory,
      attributes: attrValues, variantKey: a.variantKey,
      locationId: loc.id, location: loc.name, locationType: loc.stockCondition,
      batchNo: a.batchNo, expiryDate: batch?.expiryDate?.slice(0, 10), daysToExpiry: days,
      onHand: a.onHand, pendingIn: pendIn.get(pk) || 0, pendingOut: pendOut.get(pk) || 0,
      ...(showValue ? { unitCost: cost, totalValue: cost === undefined ? undefined : a.onHand * cost } : {}), // cost and value never leave without the permission
      minLevel: minLevel > 0 ? minLevel : undefined,
      flags,
      overCapacity: !!loc.capacityUnits && (locTotal.get(loc.id) || 0) > loc.capacityUnits,
      remainingLifespanDays: loc.stockCondition === 'Used' ? batch?.remainingLifespanDays : undefined,
      lastIssueDate: li?.slice(0, 10),
      serials: isPast || !item.serialTracked ? [] : s.serialUnits.filter(u => u.ppeItemId === item.id && u.status === 'In Stock' && u.locationId === loc.id && (!a.batchNo || u.batchNumber === a.batchNo)).map(u => ({ id: u.id, serial: u.serial })),
    });
  }

  const filtered = f.flags.length ? lines.filter(l => l.flags.some(x => f.flags.includes(x))) : lines;
  filtered.sort((x, y) => x.itemCode.localeCompare(y.itemCode) || x.location.localeCompare(y.location) || x.batchNo.localeCompare(y.batchNo));

  const belowMin = new Set(filtered.filter(l => l.flags.includes('Below Min')).map(l => `${l.ppeItemId}|${l.locationId}`));
  return {
    lines: filtered,
    kpis: {
      totalValue: showValue ? filtered.reduce((s2, l) => s2 + (l.totalValue || 0), 0) : null,
      itemsBelowMin: belowMin.size,
      batchesExpiringSoon: filtered.filter(l => l.flags.includes('Expiring Soon')).length,
      expiredBatches: filtered.filter(l => l.flags.includes('Expired')).length,
    },
    asOf, isPast, showValue,
    attributeNames: attrs.map(a => a.name),
    locationIds: inScope.map(l => l.id),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Tree (Item then Location, or Location then Item; then Variant, Batch and Serial)
// ---------------------------------------------------------------------------------------------------------------------

export interface TreeNode {
  key: string;
  level: 'item' | 'location' | 'variant' | 'batch' | 'serial';
  label: string;
  sub?: string;
  onHand: number;
  pendingIn: number;
  pendingOut: number;
  value: number | null;
  flags: Flag[];
  overCapacity?: boolean;
  line?: ReportLine; // a batch node holds its line (opens the Stock Card)
  ppeItemId?: string;
  locationId?: string;
  variantKey?: string;
  children: TreeNode[];
}

export function buildTree(report: BalanceReport, groupBy: 'item' | 'location'): TreeNode[] {
  const sum = (ls: ReportLine[], n: Pick<TreeNode, 'key' | 'level' | 'label'> & Partial<TreeNode>): TreeNode => ({
    onHand: ls.reduce((s, l) => s + l.onHand, 0),
    pendingIn: ls.reduce((s, l) => s + l.pendingIn, 0),
    pendingOut: ls.reduce((s, l) => s + l.pendingOut, 0),
    value: report.showValue ? ls.reduce((s, l) => s + (l.totalValue || 0), 0) : null,
    flags: Array.from(new Set(ls.flatMap(l => l.flags))),
    children: [],
    ...n,
  });
  const groupedBy = <T,>(arr: T[], key: (t: T) => string) => {
    const m = new Map<string, T[]>();
    for (const a of arr) m.set(key(a), [...(m.get(key(a)) || []), a]);
    return [...m.entries()];
  };

  const batchNodes = (ls: ReportLine[], parent: string): TreeNode[] =>
    ls.map(l => ({
      ...sum([l], { key: `${parent}|b|${l.key}`, level: 'batch', label: l.batchNo || '(no batch)', sub: l.expiryDate ? `exp ${l.expiryDate}` : undefined, line: l, ppeItemId: l.ppeItemId, locationId: l.locationId, variantKey: l.variantKey }),
      children: l.serials.map(s => ({ key: `${parent}|s|${s.id}`, level: 'serial' as const, label: s.serial, onHand: 1, pendingIn: 0, pendingOut: 0, value: null, flags: [], children: [] })),
    }));
  const variantNodes = (ls: ReportLine[], parent: string): TreeNode[] =>
    groupedBy(ls, l => l.variantKey).map(([v, vl]) => ({ ...sum(vl, { key: `${parent}|v|${v}`, level: 'variant', label: v || 'No variant', variantKey: v }), children: batchNodes(vl, `${parent}|v|${v}`) }));

  if (groupBy === 'item') {
    return groupedBy(report.lines, l => l.ppeItemId).map(([id, il]) => ({
      ...sum(il, { key: `i|${id}`, level: 'item', label: `${il[0].itemCode} · ${il[0].itemName}`, sub: `${il[0].itemGroup} · Cat ${il[0].riskCategory}`, ppeItemId: id }),
      children: groupedBy(il, l => l.locationId).map(([lid, ll]) => ({
        ...sum(ll, { key: `i|${id}|l|${lid}`, level: 'location', label: ll[0].location, sub: ll[0].locationType, overCapacity: ll[0].overCapacity, ppeItemId: id, locationId: lid }),
        children: variantNodes(ll, `i|${id}|l|${lid}`),
      })),
    }));
  }
  return groupedBy(report.lines, l => l.locationId).map(([lid, ll]) => ({
    ...sum(ll, { key: `l|${lid}`, level: 'location', label: ll[0].location, sub: ll[0].locationType, overCapacity: ll[0].overCapacity, locationId: lid }),
    children: groupedBy(ll, l => l.ppeItemId).map(([id, il]) => ({
      ...sum(il, { key: `l|${lid}|i|${id}`, level: 'item', label: `${il[0].itemCode} · ${il[0].itemName}`, sub: il[0].itemGroup, ppeItemId: id, locationId: lid }),
      children: variantNodes(il, `l|${lid}|i|${id}`),
    })),
  }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Export rows
// ---------------------------------------------------------------------------------------------------------------------

/** One sheet, same columns as the screen, flags as text. Cost and value are left out without the permission. */
export function exportTable(report: BalanceReport): { headers: string[]; rows: (string | number)[][] } {
  const v = report.showValue;
  const headers = [
    'Item Code', 'Item Name', 'Item Group', 'Category', 'Risk Category', ...report.attributeNames, 'Location', 'Location Type', 'Batch No', 'Expiry Date', 'Days to Expiry',
    'On Hand', 'Pending In', 'Pending Out', ...(v ? ['Unit Cost', 'Total Value'] : []), 'Min Level', 'Flags', 'Remaining Lifespan (days)', 'Last Issue Date',
  ];
  const rows = report.lines.map(l => [
    l.itemCode, l.itemName, l.itemGroup, l.category, l.riskCategory, ...report.attributeNames.map(n => l.attributes[n] || ''), l.location, l.locationType,
    l.batchNo, l.expiryDate || '', l.daysToExpiry ?? '', l.onHand, report.isPast ? '' : l.pendingIn, report.isPast ? '' : l.pendingOut,
    ...(v ? [l.unitCost ?? '', l.totalValue ?? ''] : []), l.minLevel ?? '', [...l.flags, ...(l.overCapacity ? ['Over Capacity'] : [])].join(', '), l.remainingLifespanDays ?? '', l.lastIssueDate || '',
  ]);
  return { headers, rows };
}

export function describeFilters(f: ReportFilters, s: Pick<ReportState, 'locations' | 'ppeItems' | 'itemGroups' | 'attributes'>, asOf?: string): string[] {
  const names = <T extends { id: string }>(ids: string[], list: T[], label: (t: T) => string) => ids.map(id => { const t = list.find(x => x.id === id); return t ? label(t) : id; }).join(', ');
  const valueName = (id: string) => s.attributes.flatMap(a => a.values).find(v => v.id === id)?.value || id;
  const out: string[] = [];
  if (asOf) out.push(`Balance as of ${asOf}`);
  if (f.locationIds.length) out.push(`Locations: ${names(f.locationIds, s.locations, l => l.name)}`);
  if (f.locationTypes.length) out.push(`Types: ${f.locationTypes.join(', ')}`);
  if (f.includeScrap) out.push('Scrap included');
  if (f.itemGroupIds.length) out.push(`Item groups: ${names(f.itemGroupIds, s.itemGroups, g => g.name)}`);
  if (f.itemIds.length) out.push(`Items: ${names(f.itemIds, s.ppeItems, i => i.itemCode)}`);
  if (f.attributeValueIds.length) out.push(`Attributes: ${f.attributeValueIds.map(valueName).join(', ')}`);
  if (f.batchNo) out.push(`Batch: ${f.batchNo}`);
  if (f.expiryTo) out.push(`Expiry up to ${f.expiryTo}`);
  if (f.flags.length) out.push(`Flags: ${f.flags.join(', ')}`);
  out.push(`Group by ${f.groupBy === 'item' ? 'Item then Location' : 'Location then Item'}`);
  if (f.includeZero) out.push('Zero stock included');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Stock Card
// ---------------------------------------------------------------------------------------------------------------------

export interface CardFilters { ppeItemId?: string; locationIds: string[]; variantKey?: string; batchNo?: string; from: string; to: string }
export interface CardRow {
  key: string;
  date: string;
  docType: string;
  reference: string;
  documentId?: string;
  location: string;
  batch: string;
  qtyIn: number;
  qtyOut: number;
  balance: number;
  employee: string;
  doneBy: string;
  approvedBy: string;
  broughtForward?: boolean;
}

export function defaultCardRange(now = new Date()): { from: string; to: string } {
  const from = new Date(now.getTime() - 90 * 86400000);
  return { from: ymd(from), to: ymd(now) };
}

export function buildStockCard(s: Pick<ReportState, 'ledger' | 'locations' | 'ppeItems' | 'employees'>, user: Employee, f: CardFilters): CardRow[] {
  const allowed = new Set(scopedLocations(s.locations, user).map(l => l.id));
  const locName = (id: string) => s.locations.find(l => l.id === id)?.name || id;
  const who = (id?: string) => (id ? s.employees?.find(e => e.id === id)?.name || id : '');
  const live = goLiveDate(s.ledger);
  const start = f.from + 'T00:00:00.000Z';
  const end = f.to + 'T23:59:59.999Z';
  const mine = s.ledger
    .filter(l => allowed.has(l.locationId) && (!f.locationIds.length || f.locationIds.includes(l.locationId)))
    .filter(l => (!f.ppeItemId || l.ppeItemId === f.ppeItemId) && (!f.variantKey || (l.variantKey || '') === f.variantKey) && (!f.batchNo || l.batchNumber === f.batchNo))
    .sort((a, b) => a.date.localeCompare(b.date));

  const rows: CardRow[] = [];
  const before = mine.filter(l => l.date < start).reduce((sum, l) => sum + l.qtyIn - l.qtyOut, 0);
  let bal = 0;
  // Balance brought forward when the range starts after go-live (BD Stock Card)
  if (f.from > live) {
    bal = before;
    rows.push({ key: 'bf', date: f.from, docType: 'Balance brought forward', reference: '', location: '', batch: '', qtyIn: 0, qtyOut: 0, balance: bal, employee: '', doneBy: '', approvedBy: '', broughtForward: true });
  }
  for (const l of mine) {
    if (l.date < start || l.date > end) continue;
    bal += l.qtyIn - l.qtyOut;
    rows.push({
      key: l.id, date: l.date, docType: l.docType, reference: l.reference, documentId: l.documentId, location: locName(l.locationId), batch: l.batchNumber || '-',
      qtyIn: l.qtyIn, qtyOut: l.qtyOut, balance: bal, employee: l.holderName || who(l.employeeId), doneBy: who(l.doneBy) || l.doneBy, approvedBy: who(l.approvedBy) || l.approvedBy || '',
    });
  }
  return rows;
}

/** Where a document reference opens. */
export function documentRoute(docType: string, documentId?: string): string | null {
  switch (docType) {
    case 'Opening Balance': case 'Goods Receipt': return documentId ? `/stock/opening-balances/${documentId}` : '/stock/opening-balances';
    case 'Stock IN': case 'Stock OUT': case 'Adjustment': return '/stock/adjustments';
    case 'Transfer': return '/stock/transfers';
    case 'Issue': case 'Loan': case 'Return': return '/issuances';
    case 'Scrap Reversal': return '/scrap';
    default: return null;
  }
}
