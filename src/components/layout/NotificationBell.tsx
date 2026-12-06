import * as React from 'react';
import { Bell } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { usePPEStore } from '../../store/useStore';
import { cn } from '../../lib/utils';

/** In-app notification list (BD-I466 low stock, BD-I473 replacement reminders, BD-I470 overdue loans). */
export function NotificationBell() {
  const { notifications, currentUser, notificationsFor, markNotificationsRead } = usePPEStore();
  const [open, setOpen] = React.useState(false);
  const navigate = useNavigate();
  const mine = React.useMemo(() => notificationsFor(currentUser), [notifications, currentUser]); // eslint-disable-line react-hooks/exhaustive-deps
  const unread = mine.filter(n => !n.read);

  return (
    <div className="relative">
      <button type="button" aria-label="Notifications" onClick={() => setOpen(o => !o)} className="relative p-2 text-body hover:text-ink cursor-pointer">
        <Bell className="w-4 h-4" />
        {unread.length > 0 && (
          <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-safety-red text-white text-[10px] font-bold flex items-center justify-center">{unread.length}</span>
        )}
      </button>
      {open && (
        <div className="absolute end-0 mt-1 w-80 max-h-96 overflow-auto bg-surface border border-border rounded-md shadow-lg z-40">
          <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-canvas">
            <span className="text-xs font-bold uppercase tracking-wider text-body">Notifications</span>
            {unread.length > 0 && (
              <button type="button" className="text-[11px] text-accent hover:underline cursor-pointer" onClick={() => markNotificationsRead(unread.map(n => n.id))}>Mark all read</button>
            )}
          </div>
          {mine.length === 0 && <div className="p-4 text-xs text-body text-center">Nothing to show.</div>}
          {mine.slice(0, 50).map(n => (
            <button
              key={n.id}
              type="button"
              onClick={() => { markNotificationsRead([n.id]); if (n.link) { setOpen(false); navigate(n.link); } }}
              className={cn('w-full text-start px-3 py-2 border-b border-border last:border-b-0 text-xs hover:bg-canvas cursor-pointer', !n.read && 'bg-blue-50/60')}
            >
              <div className="flex justify-between gap-2">
                <span className={cn('font-bold', n.type === 'low_stock' ? 'text-safety-amber-signal' : n.type === 'loan_overdue' ? 'text-safety-red' : 'text-ink')}>{n.title}</span>
                <span className="text-[10px] text-body shrink-0">{format(new Date(n.createdAt), 'MMM d, HH:mm')}</span>
              </div>
              <div className="text-body mt-0.5">{n.message}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
