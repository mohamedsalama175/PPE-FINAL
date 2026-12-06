import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { EmptyState } from '../components/ui/EmptyState';
import { MultiSelect } from '../components/ui/MultiSelect';
import { useToastStore } from '../store/toastStore';
import { describeSchedule } from '../lib/reportSchedule';
import { CalendarClock, Pause, Play, Trash2, Send, Info } from 'lucide-react';
import { ReportSchedule } from '../types';

/** Scheduled Stock Balance report (Story 4). The owner picks a saved view, a frequency, users and a format; each copy follows the recipient's permissions. */
export default function ReportSchedules() {
  const navigate = useNavigate();
  const { currentUser, employees, savedViews, reportSchedules, saveReportSchedule, setSchedulePaused, deleteReportSchedule, deleteReportView, runReportSchedules } = usePPEStore();
  const addToast = useToastStore(s => s.addToast);
  const isAdminish = currentUser.role === 'Admin' || currentUser.role === 'HSE Supervisor';

  const [viewId, setViewId] = React.useState(savedViews[0]?.id || '');
  const [frequency, setFrequency] = React.useState<ReportSchedule['frequency']>('Weekly');
  const [weekday, setWeekday] = React.useState(0);
  const [dayOfMonth, setDayOfMonth] = React.useState(1);
  const [time, setTime] = React.useState('08:00');
  const [recipients, setRecipients] = React.useState<string[]>([currentUser.id]);
  const [format, setFormat] = React.useState<'Excel' | 'PDF'>('Excel');

  const mine = reportSchedules.filter(s => isAdminish || s.ownerId === currentUser.id);
  const nameOf = (id: string) => employees.find(e => e.id === id)?.name || id;
  const viewName = (id: string) => savedViews.find(v => v.id === id)?.name || '(deleted view)';

  const create = () => {
    const res = saveReportSchedule({ viewId, ownerId: currentUser.id, frequency, weekday, dayOfMonth, time, recipientIds: recipients, format, paused: false });
    if (!res.success) { addToast(res.message || 'Could not save the schedule.', 'error'); return; }
    addToast('Schedule saved.', 'success');
  };

  return (
    <div className="space-y-5 pb-16 max-w-4xl">
      <PageHeader title="Scheduled Stock Reports" subtitle="Receive the Stock Balance report on a schedule without opening the system" onBack={() => navigate('/reports/stock-balance')} />

      <div className="p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 flex gap-2">
        <Info className="w-4 h-4 shrink-0 mt-0.5" />
        <span>Sending real email needs the backend service, which is not part of this app. Until it is connected, each recipient gets an in-app notification that opens the saved view with their own permissions and locations. Schedules are checked when the app is open.</span>
      </div>

      <div className="bg-surface border border-border rounded-lg p-4 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-body">New schedule</h3>
        {savedViews.length === 0 ? (
          <p className="text-xs text-body">Save a view first: open the Stock Balance report, set the filters and click Save view.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Select value={viewId} onChange={e => setViewId(e.target.value)} className="w-56" aria-label="Saved view">
              {savedViews.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </Select>
            <Select value={frequency} onChange={e => setFrequency(e.target.value as typeof frequency)} className="w-32" aria-label="Frequency">
              <option>Daily</option><option>Weekly</option><option>Monthly</option>
            </Select>
            {frequency === 'Weekly' && (
              <Select value={String(weekday)} onChange={e => setWeekday(Number(e.target.value))} className="w-36" aria-label="Weekday">
                {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => <option key={d} value={i}>{d}</option>)}
              </Select>
            )}
            {frequency === 'Monthly' && <Input type="number" min="1" max="31" value={dayOfMonth} onChange={e => setDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value) || 1)))} className="w-20" aria-label="Day of month" />}
            <Input type="time" value={time} onChange={e => setTime(e.target.value)} className="w-28" aria-label="Time" />
            <MultiSelect label="Recipients" options={employees.filter(e => e.active).map(e => ({ value: e.id, label: `${e.name} (${e.role})` }))} value={recipients} onChange={setRecipients} width="w-56" />
            <Select value={format} onChange={e => setFormat(e.target.value as 'Excel' | 'PDF')} className="w-28" aria-label="Format">
              <option>Excel</option><option>PDF</option>
            </Select>
            <Button onClick={create}>Save schedule</Button>
          </div>
        )}
      </div>

      {mine.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title="No schedules yet" />
      ) : (
        <div className="bg-surface border border-border rounded-lg divide-y divide-border">
          {mine.map(s => (
            <div key={s.id} className="p-3 flex flex-wrap items-center gap-3 text-xs">
              <div className="flex-1 min-w-[220px]">
                <div className="font-bold text-ink text-sm">{viewName(s.viewId)} {s.paused && <span className="ml-1 text-[10px] font-bold text-safety-amber-signal">PAUSED</span>}</div>
                <div className="text-body">{describeSchedule(s)} · {s.format} · to {s.recipientIds.map(nameOf).join(', ')}</div>
                <div className="text-[11px] text-body">Owner {nameOf(s.ownerId)}{s.lastRunAt ? ` · last run ${s.lastRunAt.slice(0, 16).replace('T', ' ')}` : ' · not run yet'}</div>
              </div>
              {(isAdminish || s.ownerId === currentUser.id) && (
                <div className="flex gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => { const r = runReportSchedules(new Date(), s.id); addToast(`Sent ${r.sent} copy(ies) as notifications.`, 'info'); }}><Send className="w-3.5 h-3.5 mr-1" /> Send now</Button>
                  <Button size="sm" variant="secondary" onClick={() => setSchedulePaused(s.id, !s.paused)}>{s.paused ? <><Play className="w-3.5 h-3.5 mr-1" /> Resume</> : <><Pause className="w-3.5 h-3.5 mr-1" /> Pause</>}</Button>
                  <Button size="sm" variant="ghost" className="text-safety-red" onClick={() => { if (window.confirm('Delete this schedule?')) deleteReportSchedule(s.id); }}><Trash2 className="w-3.5 h-3.5" /></Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {savedViews.length > 0 && (
        <div className="text-[11px] text-body">
          Saved views: {savedViews.map(v => (
            <span key={v.id} className="inline-flex items-center gap-1 mr-3">{v.name}
              {(isAdminish || v.ownerId === currentUser.id) && <button type="button" className="text-safety-red hover:underline cursor-pointer" onClick={() => { if (window.confirm(`Delete the view "${v.name}" and its schedules?`)) deleteReportView(v.id); }}>delete</button>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
