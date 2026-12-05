/**
 * Pure data for the dashboard tabs (BD-I490, BD-I491, BD-I492, BD-I466, BD-I473).
 * Everything takes the already-scoped inputs, so Store Keeper scoping is decided by the caller.
 */
import {
  addDays, differenceInCalendarDays, endOfDay, startOfDay, startOfMonth, startOfWeek,
} from 'date-fns';
import { Issuance, IssuanceReturn, Kit, Location, ModuleSettings, PPEItem, ScrapEntry, StockBalance } from '../types';

export interface MovementDay { date: Date; issued: number; returned: number; scrapped: number }

/** One entry per day from `from` to `to`, quantities not record counts. */
export function dailyMovements(
  from: Date, to: Date,
  issuances: Issuance[], returns: IssuanceReturn[], scraps: ScrapEntry[],
  locationIds: Set<string>
): MovementDay[] {
  const start = startOfDay(from);
  const last = startOfDay(to);
  const days: MovementDay[] = [];
  for (let d = start; d <= last; d = addDays(d, 1)) days.push({ date: d, issued: 0, returned: 0, scrapped: 0 });
  const slot = (iso: string) => {
    const i = differenceInCalendarDays(new Date(iso), start);
    return i >= 0 && i < days.length ? days[i] : undefined;
  };
  for (const i of issuances) {
    if (!locationIds.has(i.locationId) || i.isHistorical) continue;
    const s = slot(i.issueDate);
    if (s) s.issued += i.issuedQuantity ?? i.quantity;
  }
  for (const r of returns) {
    // a return of a location the user cannot see is not theirs either
    if (r.locationId && !locationIds.has(r.locationId)) continue;
    const s = slot(r.returnDate);
    if (s) s.returned += r.quantity ?? 1;
  }
  for (const sc of scraps) {
    if (sc.reversed || !locationIds.has(sc.locationId)) continue;
    const s = slot(sc.createdAt);
    if (s) s.scrapped += sc.quantity;
  }
  return days;
}

export type KitPeriod = 'today' | 'week' | 'month';

export function periodStart(period: KitPeriod, now = new Date()): Date {
  if (period === 'today') return startOfDay(now);
  if (period === 'week') return startOfWeek(now, { weekStartsOn: 6 }); // Saturday, the Egyptian work week
  return startOfMonth(now);
}

export interface TopKit {
  kit: Kit;
  issueCount: number;
  /** Items of the kit with no available stock at the user's locations. */
  itemsOut: number;
  state: 'full' | 'partial' | 'out';
}

/**
 * Top 5 active kits issued in the period at the given locations. A kit issue is counted once, not once per line:
 * lines of one transaction share a kitGroupId (older records fall back to employee + kit + minute).
 */
export function topKits(
  kits: Kit[], issuances: Issuance[], balances: StockBalance[], locationIds: Set<string>,
  period: KitPeriod, now = new Date()
): TopKit[] {
  const from = periodStart(period, now).getTime();
  const to = endOfDay(now).getTime();
  const groups = new Map<string, Set<string>>(); // kit -> distinct transactions
  for (const i of issuances) {
    if (!i.kitId || !locationIds.has(i.locationId) || i.isHistorical) continue;
    const t = new Date(i.issueDate).getTime();
    if (t < from || t > to) continue;
    const key = i.kitGroupId || `${i.employeeId}|${i.issueDate.slice(0, 16)}`;
    if (!groups.has(i.kitId)) groups.set(i.kitId, new Set());
    groups.get(i.kitId)!.add(key);
  }
  const availableFor = (itemId: string) =>
    balances.filter(b => b.ppeItemId === itemId && locationIds.has(b.locationId))
      .reduce((s, b) => s + Math.max(0, b.quantityOnHand - (b.quarantinedOnHand || 0)), 0);

  return kits
    .filter(k => k.active && !k.deletedAt && groups.has(k.id))
    .map(kit => {
      const itemsOut = kit.items.filter(ki => availableFor(ki.ppeItemId) <= 0).length;
      return {
        kit,
        issueCount: groups.get(kit.id)!.size,
        itemsOut,
        state: itemsOut === 0 ? 'full' as const : itemsOut >= kit.items.length ? 'out' as const : 'partial' as const,
      };
    })
    .sort((a, b) => b.issueCount - a.issueCount)
    .slice(0, 5);
}

export interface LowStockAlert { item: PPEItem; location: Location; available: number; level: number }

/** Available (On Hand minus Quarantined) below the Reorder Level of that location, falling back to the item level. */
export function lowStockAlerts(items: PPEItem[], locations: Location[], balances: StockBalance[], locationIds: Set<string>): LowStockAlert[] {
  const out: LowStockAlert[] = [];
  for (const b of balances) {
    if (!locationIds.has(b.locationId)) continue;
    const item = items.find(p => p.id === b.ppeItemId);
    const location = locations.find(l => l.id === b.locationId);
    if (!item || !location || !item.active || item.deletedAt) continue;
    if (location.stockCondition === 'Scrap' || location.locationType === 'Scrap') continue;
    const level = item.locationReorderLevels?.find(r => r.locationId === b.locationId)?.reorderLevel ?? item.reorderLevel;
    const available = b.quantityOnHand - (b.quarantinedOnHand || 0);
    if (level > 0 && available < level) out.push({ item, location, available, level });
  }
  return out.sort((a, b) => a.available - b.available);
}

export interface DueSummary { upcoming: number; overdue: number }

/** BD-I473: Upcoming (inside the lead time) and Overdue counts of active issued items. */
export function replacementSummary(
  issuances: Issuance[], items: PPEItem[], locations: Location[], settings: ModuleSettings,
  employeeActive: (id?: string) => boolean, now = new Date()
): DueSummary {
  let upcoming = 0, overdue = 0;
  for (const i of issuances) {
    if (i.isLoan || !i.expectedReplacementDate || (i.status !== 'issued' && i.status !== 'partially_returned')) continue;
    if (i.employeeId && !employeeActive(i.employeeId)) continue;
    const item = items.find(p => p.id === i.ppeItemId);
    const loc = locations.find(l => l.id === i.locationId);
    let lead = settings.generalLeadTimeDays || 30;
    const byCat = item && settings.categoryOverrides?.find(o => o.riskCategory === item.riskCategory);
    if (byCat) lead = byCat.leadTimeDays;
    const bySite = loc?.site && settings.siteLeadTimes?.find(s => s.site === loc.site);
    if (bySite) lead = bySite.leadTimeDays;
    const days = differenceInCalendarDays(new Date(i.expectedReplacementDate), now);
    if (days < 0) overdue++;
    else if (days <= lead) upcoming++;
  }
  return { upcoming, overdue };
}
