import * as React from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { EmptyState } from '../components/ui/EmptyState';
import { exportTablePdf } from '../lib/pdfService';
import { useToastStore } from '../store/toastStore';
import { format } from 'date-fns';
import { Printer, CornerDownLeft, Clock, Shield } from 'lucide-react';

const PAGE = 10;
const CONDITION_LABEL: Record<string, string> = { good: 'Good', damaged: 'Damaged', worn_out: 'Worn Out', lost: 'Lost' };

/** BD-I489: employee profile with Basic Info and the PPE Issuance Timeline (newest first), exportable to PDF. */
export default function EmployeeDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { employees, jobPositions, issuances, issuanceReturns, ppeItems, batches, currentUser, setEmployeeStatus, serialUnits, units } = usePPEStore();
  const addToast = useToastStore(s => s.addToast);
  const [tab, setTab] = React.useState<'info' | 'timeline'>('info');
  const [shown, setShown] = React.useState(PAGE);

  const employee = employees.find(e => e.id === id);

  const entries = React.useMemo(() => {
    if (!employee) return [];
    const nameOf = (eid?: string) => employees.find(e => e.id === eid)?.name || eid || '-';
    return issuances
      .filter(i => i.employeeId === employee.id)
      .sort((a, b) => new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime())
      .map(i => {
        const item = ppeItems.find(p => p.id === i.ppeItemId);
        const sym = units.find(u => u.id === item?.unitId)?.symbol || '';
        const batch = batches.find(b => b.batchNumber === i.batchNumber && b.ppeItemId === i.ppeItemId && b.locationId === i.locationId);
        const rets = issuanceReturns.filter(r => r.issuanceId === i.id).sort((a, b) => new Date(b.returnDate).getTime() - new Date(a.returnDate).getTime());
        const held = i.status === 'issued' || i.status === 'partially_returned';
        const lastReturn = rets[0];
        return {
          i, item, held, lastReturn,
          name: item ? item.name : i.kitId ? 'Kit item' : (i.ppeItemId || 'PPE'),
          code: item?.itemCode || '',
          batch: i.batchNumber && i.batchNumber !== 'HISTORICAL' ? i.batchNumber : '-',
          issuedBy: nameOf(i.issuedBy),
          conditionAtIssue: batch?.isReused ? 'Reused' : 'New',
          qty: `${i.issuedQuantity ?? i.quantity} ${sym}`.trim(),
          serials: (i.serialIds || []).map(sid => serialUnits.find(u => u.id === sid)?.serial).filter(Boolean).join(', '),
          returnDate: held && !lastReturn ? 'Currently Held' : lastReturn ? format(new Date(lastReturn.returnDate), 'yyyy-MM-dd') : i.status === 'replaced' ? 'Replaced' : '-',
          returnCondition: lastReturn ? CONDITION_LABEL[lastReturn.condition] : i.status === 'lost' ? 'Lost' : '-',
          replacement: i.expectedReplacementDate ? format(new Date(i.expectedReplacementDate), 'yyyy-MM-dd') : '-',
        };
      });
  }, [employee, issuances, issuanceReturns, ppeItems, batches, employees, units, serialUnits]);

  if (!employee) {
    return (
      <div>
        <PageHeader title="Employee Not Found" onBack={() => navigate('/employees')} />
        <div className="p-8 text-center bg-surface border border-border rounded-lg">
          <p className="text-body mb-4">The requested employee could not be found.</p>
          <Button onClick={() => navigate('/employees')}>Back to Employees</Button>
        </div>
      </div>
    );
  }

  const jobPosition = jobPositions.find(j => j.id === employee.jobPositionId);
  const heldCount = entries.filter(e => e.held).length;

  // The PDF always holds the full history, whatever the screen has loaded.
  const handleExportPdf = () => {
    const info = `${employee.name} (${employee.employeeCode}) · ${jobPosition?.name || employee.role} · ${employee.department || '-'} / ${employee.site || '-'} · ${employee.gender || '-'} · ${employee.status || 'Active'}${employee.email ? ' · ' + employee.email : ''}`;
    exportTablePdf({
      title: 'PPE Issuance Timeline',
      subtitle: info,
      headers: ['Item', 'Batch', 'Qty', 'Issue Date', 'Issued By', 'Condition at Issue', 'Return Date', 'Condition at Return', 'Replacement Due'],
      rows: entries.map(e => [
        `${e.name}${e.code ? ` (${e.code})` : ''}${e.serials ? ` SN: ${e.serials}` : ''}`, e.batch, e.qty, format(new Date(e.i.issueDate), 'yyyy-MM-dd'),
        e.issuedBy, e.conditionAtIssue, e.returnDate, e.returnCondition, e.replacement,
      ]),
      totals: [['Records', entries.length], ['Currently held', heldCount]],
    });
    addToast('Opening the printable PDF of the full timeline...', 'info');
  };

  const tabBtn = (id: typeof tab, label: string) => (
    <button
      onClick={() => setTab(id)}
      className={`px-4 py-2.5 text-xs font-bold uppercase tracking-wider border-b-2 cursor-pointer ${tab === id ? 'border-accent text-accent' : 'border-transparent text-body hover:text-ink'}`}
    >{label}</button>
  );

  const field = (label: string, value: React.ReactNode) => (
    <div>
      <div className="font-bold text-body uppercase tracking-wider text-[10px]">{label}</div>
      <div className="font-semibold text-ink mt-0.5 break-words">{value || '-'}</div>
    </div>
  );

  return (
    <div className="space-y-6 pb-20">
      <PageHeader
        title={`Employee: ${employee.name}`}
        subtitle="Profile and the full PPE issue and return record"
        onBack={() => navigate('/employees')}
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={handleExportPdf}><Printer className="w-4 h-4 mr-2" /> Export to PDF</Button>
            <Button onClick={() => navigate(`/issuances/new?employeeId=${employee.id}`)}>Issue New PPE</Button>
          </div>
        }
      />

      <div className="bg-surface border border-border rounded-lg p-6 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
          <div className="flex items-center gap-4">
            {employee.photoUrl
              ? <img src={employee.photoUrl} alt={employee.name} className="w-14 h-14 rounded-full object-cover" />
              : <div className="w-14 h-14 bg-accent/15 rounded-full flex items-center justify-center text-accent text-xl font-bold">{employee.name.charAt(0)}</div>}
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-ink">{employee.name}</h2>
                <StatusBadge
                  status={employee.status === 'Active' || (!employee.status && employee.active) ? 'success' : employee.status === 'Terminated' ? 'error' : 'warning'}
                  label={employee.status || (employee.active ? 'Active' : 'Inactive')}
                />
              </div>
              <div className="text-xs text-body mt-0.5 font-mono">{employee.employeeCode} &middot; {jobPosition ? jobPosition.name : employee.role}</div>
            </div>
          </div>

          {['Admin', 'HSE Supervisor'].includes(currentUser.role) && (
            <div className="flex items-center gap-2 bg-canvas p-2 rounded-md border border-border">
              <span className="text-xs font-semibold text-body">Lifecycle (G12):</span>
              <select
                value={employee.status || 'Active'}
                onChange={(e) => { setEmployeeStatus(employee.id, e.target.value as any, currentUser.id); addToast(`Employee status updated to ${e.target.value}.`, 'success'); }}
                className="text-xs font-semibold bg-surface border border-border rounded px-2.5 py-1 focus:outline-none"
              >
                <option value="Active">Active</option>
                <option value="Terminated">Terminated</option>
                <option value="Transferred">Transferred</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
          )}
        </div>

        <div className="flex border-b border-border mt-2">
          {tabBtn('info', 'Basic Info')}
          {tabBtn('timeline', `Issuance Timeline (${entries.length})`)}
        </div>

        {tab === 'info' && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-5 text-xs">
            {field('Employee ID', <span className="font-mono">{employee.employeeCode}</span>)}
            {field('Job Position', jobPosition?.name || employee.role)}
            {field('Site / Department', `${employee.site || '-'} / ${employee.department || '-'}`)}
            {field('Gender', employee.gender)}
            {field('Status', employee.status || (employee.active ? 'Active' : 'Inactive'))}
            {field('Email', employee.email)}
            {field('Currently held', `${heldCount} item(s)`)}
            {field('Lifespan reminders', employee.status === 'Terminated' || employee.status === 'Transferred'
              ? <span className="text-safety-red">Stopped (held items stay on the profile)</span>
              : <span className="text-safety-green">Active</span>)}
          </div>
        )}
      </div>

      {tab === 'timeline' && (
        <div className="bg-surface border border-border rounded-lg overflow-hidden shadow-sm">
          <div className="p-4 border-b border-border bg-canvas flex justify-between items-center">
            <h3 className="text-xs font-bold uppercase tracking-wider text-body flex items-center gap-2"><Clock className="w-4 h-4 text-accent" /> Issuance Timeline, newest first</h3>
            <Button size="sm" variant="secondary" onClick={handleExportPdf}><Printer className="w-3.5 h-3.5 mr-1" /> Export to PDF</Button>
          </div>

          {entries.length === 0 ? (
            <EmptyState icon={<Shield />} title="No PPE issued yet" description="This employee has not received any PPE." />
          ) : (
            <ol className="divide-y divide-border">
              {entries.slice(0, shown).map(e => (
                <li key={e.i.id} className="p-4 flex gap-4 text-xs">
                  <div className="flex flex-col items-center">
                    <span className={`w-3 h-3 rounded-full mt-1 ${e.held ? 'bg-accent' : 'bg-gray-300'}`} />
                    <span className="flex-1 w-px bg-border mt-1" />
                  </div>
                  <div className="flex-1 grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2">
                    <div className="col-span-2">
                      <div className="font-bold text-sm text-ink">{e.name} <span className="font-normal text-body">x {e.qty}</span></div>
                      <div className="text-body font-mono text-[11px]">{e.code} &middot; Batch {e.batch} &middot; {e.i.reference || e.i.id}</div>
                      {e.serials && <div className="text-[10px] font-mono text-accent">SN: {e.serials}</div>}
                    </div>
                    <div><div className="text-[10px] font-bold uppercase text-body">Issued</div>{format(new Date(e.i.issueDate), 'yyyy-MM-dd')} by {e.issuedBy}<div className="text-body">Condition: {e.conditionAtIssue}</div></div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-body">Return</div>
                      {e.returnDate === 'Currently Held'
                        ? <span className="font-bold text-accent">Currently Held</span>
                        : <>{e.returnDate}<div className="text-body">Condition: {e.returnCondition}</div></>}
                    </div>
                    <div><div className="text-[10px] font-bold uppercase text-body">Expected replacement</div>{e.replacement}</div>
                    {e.held && (
                      <div className="flex items-end">
                        {!e.i.isLoan && <Button size="sm" variant="secondary" onClick={() => navigate(`/issuances?return=${e.i.id}`)}><CornerDownLeft className="w-3.5 h-3.5 mr-1" /> Return</Button>}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}

          {entries.length > shown && (
            <div className="p-3 border-t border-border text-center">
              <Button size="sm" variant="ghost" onClick={() => setShown(s => s + PAGE)}>Load more ({entries.length - shown} older)</Button>
              <span className="block text-[10px] text-body mt-1">The PDF always includes the full history.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
