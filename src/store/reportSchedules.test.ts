import { describe, it, expect, beforeEach } from 'vitest';
import { usePPEStore } from './useStore';
import { resetStore, store, STORE_KEEPER, HSE, ADMIN } from '../test/storeTestUtils';
import { defaultFilters } from '../lib/stockReport';
import { lastOccurrence, isScheduleDue } from '../lib/reportSchedule';

/** Story 4: scheduled Stock Balance report. The email itself needs a backend; here each copy is an in-app notification. */
const make = (over: Record<string, unknown> = {}) => {
  const view = store().saveReportView('Site A, Expiring Soon', { ...defaultFilters(), flags: ['Expiring Soon', 'Below Min'] }, ADMIN);
  const res = store().saveReportSchedule({ viewId: view.id, ownerId: ADMIN, frequency: 'Daily', time: '08:00', recipientIds: [HSE, STORE_KEEPER], format: 'Excel', paused: false, ...over } as any);
  return { view, id: res.id!, res };
};
const old = new Date('2026-12-01T00:00:00');
const backdate = (id: string) => usePPEStore.setState(s => ({ reportSchedules: s.reportSchedules.map(x => x.id === id ? { ...x, createdAt: old.toISOString() } : x) }));

beforeEach(() => resetStore());

describe('schedule timing', () => {
  const at = (s: string) => new Date(s);
  it('daily, weekly and monthly find their last occurrence', () => {
    expect(lastOccurrence({ frequency: 'Daily', time: '08:00' }, at('2026-12-05T09:00:00')).getDate()).toBe(5);
    expect(lastOccurrence({ frequency: 'Daily', time: '08:00' }, at('2026-12-05T07:00:00')).getDate()).toBe(4);
    const w = lastOccurrence({ frequency: 'Weekly', weekday: 0, time: '08:00' }, at('2026-12-05T12:00:00')); // Saturday -> Sunday 29 Nov
    expect([w.getDay(), w.getDate()]).toEqual([0, 29]);
    const m = lastOccurrence({ frequency: 'Monthly', dayOfMonth: 31, time: '08:00' }, at('2026-12-05T12:00:00')); // November has 30 days
    expect([m.getMonth(), m.getDate()]).toEqual([10, 30]);
  });
  it('is due once per occurrence, and a paused schedule is never due', () => {
    const s = { frequency: 'Daily', time: '08:00', paused: false, createdAt: '2026-12-01T00:00:00', id: 'x', viewId: 'v', ownerId: 'o', recipientIds: [], format: 'Excel' } as any;
    expect(isScheduleDue(s, at('2026-12-05T09:00:00'))).toBe(true);
    expect(isScheduleDue({ ...s, lastRunAt: '2026-12-05T08:30:00' }, at('2026-12-05T09:00:00'))).toBe(false);
    expect(isScheduleDue({ ...s, paused: true }, at('2026-12-05T09:00:00'))).toBe(false);
    expect(isScheduleDue({ ...s, createdAt: '2026-12-05T08:30:00' }, at('2026-12-05T09:00:00'))).toBe(false); // a new schedule waits for its next time
  });
});

describe('running schedules', () => {
  const now = new Date('2026-12-05T09:00:00');

  it('sends a copy to each recipient on time, once', () => {
    const { id } = make();
    backdate(id);
    expect(store().runReportSchedules(now).sent).toBe(2);
    expect(store().runReportSchedules(now).sent).toBe(0);
    const reps = store().notifications.filter(n => n.type === 'report');
    expect(reps.map(n => n.userId).sort()).toEqual([HSE, STORE_KEEPER].sort());
    expect(reps[0].link).toMatch(/\/reports\/stock-balance\?view=/);
  });

  it('each copy follows the recipient: no value for a Store Keeper, only assigned locations', () => {
    const { id } = make({ recipientIds: [HSE, STORE_KEEPER] });
    backdate(id);
    store().runReportSchedules(now);
    const hse = store().notifications.find(n => n.userId === HSE)!.message;
    const sk = store().notifications.find(n => n.userId === STORE_KEEPER)!.message;
    expect(hse).toMatch(/value/);
    expect(sk).not.toMatch(/value/);
  });

  it('no matching rows: the copy says No items match', () => {
    const view = store().saveReportView('Nothing', { ...defaultFilters(), batchNo: 'DOES-NOT-EXIST' }, ADMIN);
    const { id } = store().saveReportSchedule({ viewId: view.id, ownerId: ADMIN, frequency: 'Daily', time: '08:00', recipientIds: [HSE], format: 'PDF', paused: false }) as any;
    backdate(id);
    store().runReportSchedules(now);
    expect(store().notifications.find(n => n.userId === HSE)!.message).toMatch(/No items match/);
  });

  it('an inactive recipient is skipped and the owner is told', () => {
    const { id } = make({ recipientIds: [HSE, 'emp-11'] }); // emp-11 is Terminated
    backdate(id);
    store().runReportSchedules(now);
    expect(store().notifications.some(n => n.userId === 'emp-11')).toBe(false);
    expect(store().notifications.find(n => n.userId === ADMIN && /not sent/.test(n.message))).toBeTruthy();
    expect(store().notifications.some(n => n.userId === HSE && n.type === 'report')).toBe(true);
  });

  it('the owner can pause and delete; recipients must be users of the system', () => {
    const { id } = make();
    backdate(id);
    store().setSchedulePaused(id, true);
    expect(store().runReportSchedules(now).sent).toBe(0);
    expect(store().saveReportSchedule({ viewId: store().savedViews[0].id, ownerId: ADMIN, frequency: 'Daily', time: '08:00', recipientIds: ['nobody@example.com'], format: 'Excel', paused: false }).success).toBe(false);
    store().deleteReportSchedule(id);
    expect(store().reportSchedules).toHaveLength(0);
  });

  it('deleting a saved view deletes its schedules', () => {
    const { view } = make();
    store().deleteReportView(view.id);
    expect(store().reportSchedules).toHaveLength(0);
  });
});
