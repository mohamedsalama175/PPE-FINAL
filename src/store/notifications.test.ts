import { describe, it, expect, beforeEach } from 'vitest';
import { usePPEStore } from './useStore';
import { resetStore, store, STORE_KEEPER, LOAN_SIGS } from '../test/storeTestUtils';

/** BD-I466 low stock (once per crossing), BD-I473 replacement reminders (once per item), BD-I470 overdue loans. */
const ITEM = 'ppe-1';

const setOnHand = (qty: number) =>
  usePPEStore.setState(s => ({
    stockBalances: s.stockBalances.map(b => (b.ppeItemId === ITEM && b.locationId === 'loc-1' ? { ...b, quantityOnHand: qty, quarantinedOnHand: 0 } : b)),
  }));
const lows = () => store().notifications.filter(n => n.type === 'low_stock' && n.locationId === 'loc-1' && n.message.includes(store().ppeItems.find(p => p.id === ITEM)!.itemCode));

beforeEach(() => {
  resetStore();
  store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === ITEM)!, reorderLevel: 10, locationReorderLevels: [] } as any, 'test');
});

describe('low stock (BD-I466)', () => {
  it('notifies once when Available drops below the level and again only after it recovered', () => {
    setOnHand(50);
    store().runNotificationChecks();
    expect(lows()).toHaveLength(0);

    setOnHand(5);
    store().runNotificationChecks();
    store().runNotificationChecks(); // running again does not repeat it
    expect(lows()).toHaveLength(1);

    setOnHand(4);
    store().runNotificationChecks();
    expect(lows()).toHaveLength(1);

    setOnHand(50); // recovered
    store().runNotificationChecks();
    setOnHand(3); // crossed down again
    store().runNotificationChecks();
    expect(lows()).toHaveLength(2);
  });

  it('quarantined stock counts in On Hand but not in Available', () => {
    usePPEStore.setState(s => ({
      stockBalances: s.stockBalances.map(b => (b.ppeItemId === ITEM && b.locationId === 'loc-1' ? { ...b, quantityOnHand: 50, quarantinedOnHand: 45 } : b)),
    }));
    store().runNotificationChecks();
    expect(lows()).toHaveLength(1);
  });

  it('an item with no level is never flagged', () => {
    store().saveEntity('ppeItems', { ...store().ppeItems.find(p => p.id === ITEM)!, reorderLevel: 0, locationReorderLevels: [] } as any, 'test');
    setOnHand(0);
    store().runNotificationChecks();
    expect(lows()).toHaveLength(0);
  });

  it('the Store Keeper of the location sees it, one of another site does not', () => {
    setOnHand(1);
    store().runNotificationChecks();
    const mine = store().notificationsFor(store().employees.find(e => e.id === STORE_KEEPER)!);
    expect(mine.some(n => n.type === 'low_stock' && n.locationId === 'loc-1')).toBe(true);
    const other = store().employees.find(e => e.id === 'emp-4')!;
    expect(store().notificationsFor(other).some(n => n.type === 'low_stock')).toBe(false);
  });
});

describe('replacement reminders (BD-I473)', () => {
  const issueDueIn = (days: number, employeeId = 'emp-4') => {
    const res = store().issueItem({
      employeeId, ppeItemId: ITEM, locationId: 'loc-1', quantity: 1, batchNumber: 'B-26-001',
      issueDate: new Date().toISOString(), issuedBy: STORE_KEEPER,
    } as any);
    usePPEStore.setState(s => ({
      issuances: s.issuances.map(i => (i.id === res.id ? { ...i, expectedReplacementDate: new Date(Date.now() + days * 86400000).toISOString() } : i)),
    }));
    return res.id;
  };
  const due = (id: string) => store().notifications.filter(n => n.type === 'replacement_due' && n.dedupeKey.startsWith(`due:${id}`));

  it('one reminder per item for the officer and one for the employee, no repeats', () => {
    const id = issueDueIn(5);
    store().runNotificationChecks();
    store().runNotificationChecks();
    expect(due(id).map(n => n.dedupeKey).sort()).toEqual([`due:${id}:employee`, `due:${id}:officer`]);
    expect(store().issuances.find(i => i.id === id)!.reminderSentAt).toBeTruthy();
    expect(due(id).find(n => n.userId)!.userId).toBe('emp-4');
  });

  it('an item still far from its date gets nothing yet', () => {
    const id = issueDueIn(400);
    store().runNotificationChecks();
    expect(due(id)).toHaveLength(0);
  });

  it('an employee with no email is logged, the officer is still notified', () => {
    const id = issueDueIn(2);
    store().runNotificationChecks();
    expect(store().auditLogs.some(a => a.action === 'REMINDER_EMAIL_FAILED' && a.objectReference === store().issuances.find(i => i.id === id)!.reference)).toBe(true);
    expect(due(id).some(n => n.dedupeKey.endsWith(':officer'))).toBe(true);
  });

  it('a Terminated employee gets no reminder', () => {
    const id = issueDueIn(2, 'emp-4');
    store().setEmployeeStatus('emp-4', 'Terminated', STORE_KEEPER);
    store().runNotificationChecks();
    expect(due(id)).toHaveLength(0);
  });
});

describe('overdue loans (BD-I470)', () => {
  it('reminds the Store Keeper with the recipient phone and the host, once', () => {
    const res = store().issueLoan({
      holderName: 'Contractor C', holderType: 'Contractor', companyName: 'ABC', contactNumber: '01001234567', hostEmployeeId: 'emp-2',
      locationId: 'loc-1', expectedReturnDate: new Date(Date.now() - 86400000).toISOString(), items: [{ ppeItemId: ITEM, quantity: 1 }],
      ...LOAN_SIGS, issuedBy: STORE_KEEPER,
    });
    store().runNotificationChecks();
    store().runNotificationChecks();
    const n = store().notifications.filter(x => x.type === 'loan_overdue' && x.dedupeKey.startsWith(`loan:${res.id}`));
    expect(n).toHaveLength(2);
    expect(n.find(x => x.dedupeKey.endsWith(':officer'))!.message).toContain('01001234567');
    expect(n.find(x => x.dedupeKey.endsWith(':host'))!.userId).toBe('emp-2');
  });
});
