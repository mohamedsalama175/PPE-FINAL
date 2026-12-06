import { ReportSchedule } from '../types';

/** The latest time this schedule should have run at or before `now`. */
export function lastOccurrence(s: Pick<ReportSchedule, 'frequency' | 'weekday' | 'dayOfMonth' | 'time'>, now: Date): Date {
  const [h, m] = s.time.split(':').map(Number);
  const at = (d: Date) => { const x = new Date(d); x.setHours(h || 0, m || 0, 0, 0); return x; };
  if (s.frequency === 'Daily') {
    const t = at(now);
    if (t > now) t.setDate(t.getDate() - 1);
    return t;
  }
  if (s.frequency === 'Weekly') {
    const t = at(now);
    const back = (now.getDay() - (s.weekday ?? 0) + 7) % 7;
    t.setDate(t.getDate() - back);
    if (t > now) t.setDate(t.getDate() - 7);
    return t;
  }
  const dayIn = (y: number, mo: number) => Math.min(s.dayOfMonth || 1, new Date(y, mo + 1, 0).getDate());
  let t = at(new Date(now.getFullYear(), now.getMonth(), dayIn(now.getFullYear(), now.getMonth())));
  if (t > now) {
    const y = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
    const mo = (now.getMonth() + 11) % 12;
    t = at(new Date(y, mo, dayIn(y, mo)));
  }
  return t;
}

/** Due when an occurrence has passed since the last run (a new schedule counts from when it was made). */
export function isScheduleDue(s: ReportSchedule, now: Date): boolean {
  if (s.paused) return false;
  const since = new Date(s.lastRunAt || s.createdAt);
  return lastOccurrence(s, now) > since;
}

export function describeSchedule(s: Pick<ReportSchedule, 'frequency' | 'weekday' | 'dayOfMonth' | 'time'>): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (s.frequency === 'Daily') return `Daily ${s.time}`;
  if (s.frequency === 'Weekly') return `Weekly, ${days[s.weekday ?? 0]} ${s.time}`;
  return `Monthly, day ${s.dayOfMonth || 1} at ${s.time}`;
}
