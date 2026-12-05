import { describe, it, expect } from 'vitest';
import { dailyMovements, topKits, lowStockAlerts, periodStart } from './dashboardData';

const loc = new Set(['L1']);
const iso = (d: string) => new Date(d + 'T10:00:00').toISOString();

describe('dailyMovements (BD-I490)', () => {
  const issuances: any[] = [
    { id: 'a', locationId: 'L1', issueDate: iso('2026-12-01'), quantity: 2, issuedQuantity: 5 },
    { id: 'b', locationId: 'L2', issueDate: iso('2026-12-01'), quantity: 9 }, // not the user's location
    { id: 'h', locationId: 'L1', issueDate: iso('2026-12-01'), quantity: 9, isHistorical: true },
  ];
  const returns: any[] = [{ returnDate: iso('2026-12-02'), quantity: 3, locationId: 'L1' }, { returnDate: iso('2026-12-02'), quantity: 4, locationId: 'L2' }];
  const scraps: any[] = [{ createdAt: iso('2026-12-02'), quantity: 2, locationId: 'L1', reversed: false }, { createdAt: iso('2026-12-02'), quantity: 7, locationId: 'L1', reversed: true }];

  it('is one entry per day, counts units and keeps to the user\'s locations', () => {
    const days = dailyMovements(new Date('2026-11-30T00:00:00'), new Date('2026-12-03T00:00:00'), issuances, returns, scraps, loc);
    expect(days).toHaveLength(4);
    expect(days.map(d => [d.issued, d.returned, d.scrapped])).toEqual([[0, 0, 0], [5, 0, 0], [0, 3, 2], [0, 0, 0]]);
  });
  it('a period with no movements is all zero', () => {
    const days = dailyMovements(new Date('2026-01-01T00:00:00'), new Date('2026-01-05T00:00:00'), issuances, returns, scraps, loc);
    expect(days.every(d => d.issued + d.returned + d.scrapped === 0)).toBe(true);
  });
});

describe('topKits (BD-I492)', () => {
  const now = new Date('2026-12-03T12:00:00');
  const kits: any[] = [
    { id: 'k1', name: 'Welder', active: true, items: [{ ppeItemId: 'i1', qty: 1 }, { ppeItemId: 'i2', qty: 1 }] },
    { id: 'k2', name: 'Fitter', active: true, items: [{ ppeItemId: 'i1', qty: 1 }] },
    { id: 'k3', name: 'Old', active: false, items: [{ ppeItemId: 'i1', qty: 1 }] },
    { id: 'k4', name: 'Trashed', active: true, deletedAt: '2026-01-01', items: [{ ppeItemId: 'i1', qty: 1 }] },
  ];
  const line = (kitId: string, group: string, date = '2026-12-02') => ({ id: Math.random(), kitId, kitGroupId: group, locationId: 'L1', issueDate: iso(date), employeeId: 'e' });
  const balances: any[] = [{ ppeItemId: 'i1', locationId: 'L1', quantityOnHand: 5 }, { ppeItemId: 'i2', locationId: 'L1', quantityOnHand: 0 }];

  it('counts a kit once per transaction, not once per line', () => {
    const iss: any[] = [line('k1', 'g1'), line('k1', 'g1'), line('k1', 'g2'), line('k2', 'g3')];
    const top = topKits(kits, iss, balances, loc, 'week', now);
    expect(top.map(t => [t.kit.id, t.issueCount])).toEqual([['k1', 2], ['k2', 1]]);
  });
  it('leaves out inactive and trashed kits and issues outside the period', () => {
    const iss: any[] = [line('k3', 'g1'), line('k4', 'g2'), line('k1', 'g3', '2026-10-01')];
    expect(topKits(kits, iss, balances, loc, 'month', now)).toHaveLength(0);
  });
  it('flags partial and no stock', () => {
    const iss: any[] = [line('k1', 'g1'), line('k2', 'g2')];
    const top = topKits(kits, iss, balances, loc, 'week', now);
    expect(top.find(t => t.kit.id === 'k1')).toMatchObject({ state: 'partial', itemsOut: 1 });
    expect(top.find(t => t.kit.id === 'k2')!.state).toBe('full');
    const none = topKits(kits, iss, balances.map(b => ({ ...b, quantityOnHand: 0 })), loc, 'week', now);
    expect(none.every(t => t.state === 'out')).toBe(true);
  });
  it('periods start today / this week / this month', () => {
    expect(periodStart('today', now).getDate()).toBe(3);
    expect(periodStart('month', now).getDate()).toBe(1);
    expect(periodStart('week', now).getTime()).toBeLessThanOrEqual(periodStart('today', now).getTime());
  });
});

describe('lowStockAlerts (BD-I466)', () => {
  const items: any[] = [{ id: 'i1', active: true, reorderLevel: 10, locationReorderLevels: [{ locationId: 'L1', reorderLevel: 20 }], name: 'x', itemCode: 'X' }];
  const locations: any[] = [{ id: 'L1', stockCondition: 'New' }, { id: 'L2', stockCondition: 'New' }];
  it('uses the level of the location and Available, not On Hand', () => {
    const balances: any[] = [{ ppeItemId: 'i1', locationId: 'L1', quantityOnHand: 25, quarantinedOnHand: 10 }];
    expect(lowStockAlerts(items, locations, balances, new Set(['L1']))).toMatchObject([{ available: 15, level: 20 }]);
  });
  it('falls back to the item level and skips locations the user cannot see', () => {
    const balances: any[] = [{ ppeItemId: 'i1', locationId: 'L2', quantityOnHand: 5 }];
    expect(lowStockAlerts(items, locations, balances, new Set(['L2']))).toMatchObject([{ available: 5, level: 10 }]);
    expect(lowStockAlerts(items, locations, balances, new Set(['L1']))).toHaveLength(0);
  });
});
