import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { EmptyState } from '../components/ui/EmptyState';
import { MultiSelect } from '../components/ui/MultiSelect';
import { useToastStore } from '../store/toastStore';
import { exportTablePdf } from '../lib/pdfService';
import { downloadXlsx } from '../lib/xlsxExport';
import {
  FLAGS, Flag, buildStockBalance, buildTree, canViewStockValue, checkAsOf, defaultFilters, describeFilters, exportTable, goLiveDate, scopedLocations, TreeNode,
} from '../lib/stockReport';
import { ReportFilters } from '../types';
import { ChevronRight, ChevronDown, Download, FileText, Save, Layers, CalendarClock, AlertTriangle } from 'lucide-react';

const FLAG_STYLE: Record<string, string> = {
  Expired: 'bg-red-100 text-red-800 border-red-300',
  'Expiring Soon': 'bg-orange-100 text-orange-800 border-orange-300',
  'Below Min': 'bg-yellow-100 text-yellow-800 border-yellow-300',
  'Zero Stock': 'bg-gray-100 text-gray-700 border-gray-300',
  'Slow Moving': 'bg-blue-100 text-blue-800 border-blue-300',
  'Over Capacity': 'bg-red-50 text-red-700 border-red-200',
};
const Chip: React.FC<{ f: string }> = ({ f }) => <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${FLAG_STYLE[f]}`}>{f}</span>;

const money = (v: number | null | undefined) => (v === null || v === undefined ? '-' : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));

/** Stock Balance report: all levels, columns, flags and filters, with an as-of date and exports. */
export default function StockBalanceReport() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const st = usePPEStore();
  const { currentUser, locations, ppeItems, itemGroups, attributes, savedViews, saveReportView } = st;
  const addToast = useToastStore(s => s.addToast);

  const [filters, setFilters] = React.useState<ReportFilters>(() => {
    const v = savedViews.find(x => x.id === params.get('view'));
    return v ? v.filters : defaultFilters();
  });
  const today = new Date().toISOString().slice(0, 10);
  const [asOf, setAsOf] = React.useState(today);
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const set = (p: Partial<ReportFilters>) => setFilters(f => ({ ...f, ...p }));

  const live = goLiveDate(st.ledger);
  const check = checkAsOf(asOf, st.ledger);
  const effectiveAsOf = check.ok ? asOf : today;
  const showValue = canViewStockValue(currentUser);

  // The report is rebuilt when a filter changes; a 10,000 line report stays well under the 3 second goal because it is one pass over the ledger.
  const report = React.useMemo(
    () => buildStockBalance(st, currentUser, filters, effectiveAsOf),
    [st.ledger, st.batches, st.ppeItems, st.locations, st.stockAdjustments, st.openingBalances, st.serialUnits, st.moduleSettings, currentUser, filters, effectiveAsOf] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const tree = React.useMemo(() => buildTree(report, filters.groupBy), [report, filters.groupBy]);
  const mine = scopedLocations(locations, currentUser);

  const toggle = (k: string) => setOpen(o => { const n = new Set(o); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const expandAll = () => {
    const keys: string[] = [];
    const walk = (n: TreeNode) => { if (n.children.length) { keys.push(n.key); n.children.forEach(walk); } };
    tree.forEach(walk);
    setOpen(new Set(keys));
  };

  const openCard = (n: TreeNode) => {
    const q = new URLSearchParams();
    if (n.ppeItemId) q.set('item', n.ppeItemId);
    if (n.locationId) q.set('location', n.locationId);
    if (n.variantKey) q.set('variant', n.variantKey);
    if (n.line?.batchNo) q.set('batch', n.line.batchNo);
    if (report.isPast) q.set('to', report.asOf);
    navigate(`/reports/stock-card?${q.toString()}`);
  };

  const filterLines = [...describeFilters(filters, st, report.isPast ? report.asOf : undefined)];
  const exp = () => exportTable(report);

  const doExcel = async () => {
    const { headers, rows } = exp();
    await downloadXlsx(`stock_balance_${report.asOf}.xlsx`, 'Stock Balance', headers, rows, [`Stock Balance${report.isPast ? ` as of ${report.asOf}` : ''}`, ...filterLines, `Printed by ${currentUser.name} on ${today}`]);
  };
  const doPdf = () => {
    const { headers, rows } = exp();
    exportTablePdf({
      title: 'Stock Balance Report', subtitle: report.isPast ? `Balance as of ${report.asOf}` : `Live balance, ${today}`,
      headers, rows, headerLines: filterLines, printedBy: currentUser.name, signatureLines: ['Prepared by (Store Keeper)', 'Reviewed by (HSE Manager)'],
      totals: [['Lines', report.lines.length], ...(report.showValue ? [['Total value (EGP)', money(report.kpis.totalValue)] as [string, string]] : []), ['Below min', report.kpis.itemsBelowMin], ['Expiring soon', report.kpis.batchesExpiringSoon], ['Expired', report.kpis.expiredBatches]],
    });
  };

  const saveView = () => {
    const name = window.prompt('Name this view (it can be scheduled by email):');
    if (!name) return;
    saveReportView(name, filters, currentUser.id);
    addToast('View saved. Schedule it under Reports, Scheduled Reports.', 'success');
  };

  const kpi = (label: string, value: React.ReactNode, color: string, flag?: Flag) => (
    <button
      type="button" disabled={!flag}
      onClick={() => flag && set({ flags: filters.flags.includes(flag) ? filters.flags.filter(f => f !== flag) : [...filters.flags, flag] })}
      className={`p-3 text-start bg-surface border rounded ${flag ? 'cursor-pointer hover:bg-canvas' : 'cursor-default'} ${flag && filters.flags.includes(flag) ? 'border-accent ring-1 ring-accent' : 'border-border'}`}
    >
      <div className="text-[10px] font-bold uppercase tracking-wider text-body">{label}</div>
      <div className={`text-xl font-bold ${color}`}>{value}</div>
    </button>
  );

  const attrOptions = attributes.filter(a => a.active && !a.deletedAt).flatMap(a => a.values.map(v => ({ value: v.id, label: v.value, group: a.name })));

  const renderNode = (n: TreeNode, depth: number): React.ReactNode => {
    const isOpen = open.has(n.key);
    const expandable = n.children.length > 0;
    return (
      <React.Fragment key={n.key}>
        <tr className={`border-b border-border hover:bg-canvas/60 ${n.level === 'batch' ? 'cursor-pointer' : ''}`} onClick={() => (n.level === 'batch' ? openCard(n) : expandable && toggle(n.key))}>
          <td className="px-3 py-2" style={{ paddingInlineStart: 12 + depth * 18 }}>
            <div className="flex items-center gap-1.5">
              {expandable ? (isOpen ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />) : <span className="w-3.5" />}
              <span className={n.level === 'item' || (n.level === 'location' && filters.groupBy === 'location') ? 'font-bold text-ink' : n.level === 'batch' ? 'font-mono text-xs text-accent' : 'text-ink'}>{n.label}</span>
              {n.sub && <span className="text-[10px] text-body">{n.sub}</span>}
              {n.overCapacity && <Chip f="Over Capacity" />}
            </div>
          </td>
          <td className="px-3 py-2 text-right font-mono font-bold">{n.onHand}</td>
          <td className="px-3 py-2 text-right font-mono text-body">{report.isPast ? '' : n.pendingIn || ''}</td>
          <td className="px-3 py-2 text-right font-mono text-body">{report.isPast ? '' : n.pendingOut || ''}</td>
          {showValue && <td className="px-3 py-2 text-right font-mono">{n.level === 'serial' ? '' : money(n.value)}</td>}
          <td className="px-3 py-2"><div className="flex flex-wrap gap-1">{n.level !== 'serial' && n.flags.map(f => <Chip key={f} f={f} />)}</div></td>
          <td className="px-3 py-2 text-xs text-body">
            {n.line ? `${n.line.expiryDate ? `exp ${n.line.expiryDate}` : ''}${n.line.daysToExpiry !== undefined ? ` (${n.line.daysToExpiry}d)` : ''}${n.line.remainingLifespanDays !== undefined ? ` · ${n.line.remainingLifespanDays}d life left` : ''}${n.line.lastIssueDate ? ` · last issue ${n.line.lastIssueDate}` : ''}` : ''}
          </td>
        </tr>
        {isOpen && n.children.map(c => renderNode(c, depth + 1))}
      </React.Fragment>
    );
  };

  return (
    <div className="space-y-4 pb-16">
      <PageHeader
        title="Stock Balance Report"
        subtitle="What we hold, what it is worth and what needs action: every item, location, variant and batch"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={saveView}><Save className="w-4 h-4 mr-2" /> Save view</Button>
            <Button variant="secondary" onClick={() => navigate('/reports/schedules')}><CalendarClock className="w-4 h-4 mr-2" /> Scheduled reports</Button>
            <Button variant="secondary" disabled={report.lines.length === 0} onClick={doExcel}><Download className="w-4 h-4 mr-2" /> Excel</Button>
            <Button variant="secondary" onClick={doPdf}><FileText className="w-4 h-4 mr-2" /> PDF</Button>
          </div>
        }
      />

      {report.isPast && (
        <div className="p-3 bg-blue-50 border border-blue-200 rounded text-xs font-semibold text-blue-900 flex items-center gap-2">
          <CalendarClock className="w-4 h-4" /> Balance as of {report.asOf}. Pending In and Pending Out are not shown, flags are worked out against this date.
        </div>
      )}
      {check.ok === false && (
        <div className="p-3 bg-red-50 border border-red-200 rounded text-xs font-semibold text-safety-red flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" /> {check.message} Showing the live balance.
        </div>
      )}

      {/* Filters */}
      <div className="bg-surface border border-border rounded p-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <MultiSelect label="Location" options={mine.map(l => ({ value: l.id, label: l.name }))} value={filters.locationIds} onChange={v => set({ locationIds: v })} />
          <MultiSelect label="Type" options={['New', 'Used', 'Scrap'].map(t => ({ value: t, label: t }))} value={filters.locationTypes} onChange={v => set({ locationTypes: v })} width="w-36" />
          <MultiSelect label="Item group" options={itemGroups.filter(g => !g.deletedAt).map(g => ({ value: g.id, label: g.name }))} value={filters.itemGroupIds} onChange={v => set({ itemGroupIds: v })} />
          <MultiSelect label="Item" options={ppeItems.filter(p => !p.deletedAt).map(p => ({ value: p.id, label: `${p.itemCode} ${p.name}` }))} value={filters.itemIds} onChange={v => set({ itemIds: v })} width="w-52" />
          <MultiSelect label="Attributes" options={attrOptions} value={filters.attributeValueIds} onChange={v => set({ attributeValueIds: v })} />
          <MultiSelect label="Flag" options={FLAGS.map(f => ({ value: f, label: f }))} value={filters.flags} onChange={v => set({ flags: v })} width="w-44" />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Input value={filters.batchNo} onChange={e => set({ batchNo: e.target.value })} placeholder="Batch No" className="w-36" aria-label="Batch No" />
          <label className="flex items-center gap-1.5 font-semibold text-body">Expiry up to <Input type="date" value={filters.expiryTo} onChange={e => set({ expiryTo: e.target.value })} className="w-36" /></label>
          <label className="flex items-center gap-1.5 font-semibold text-body">As of <Input type="date" value={asOf} min={live} max={today} onChange={e => setAsOf(e.target.value)} className="w-36" aria-label="As-of date" /></label>
          <label className="flex items-center gap-1.5 font-semibold text-body"><Layers className="w-3.5 h-3.5" />
            <Select value={filters.groupBy} onChange={e => set({ groupBy: e.target.value as 'item' | 'location' })} className="w-44" aria-label="Group by">
              <option value="item">Item then Location</option>
              <option value="location">Location then Item</option>
            </Select>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={filters.includeZero} onChange={e => set({ includeZero: e.target.checked })} /> Include zero stock</label>
          <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={filters.includeScrap} onChange={e => set({ includeScrap: e.target.checked })} /> Include Scrap</label>
          <button type="button" className="text-accent hover:underline cursor-pointer" onClick={() => { setFilters(defaultFilters()); setAsOf(today); }}>Reset</button>
          {savedViews.length > 0 && (
            <Select value="" onChange={e => { const v = savedViews.find(x => x.id === e.target.value); if (v) setFilters(v.filters); }} className="w-44" aria-label="Saved views">
              <option value="">Saved views...</option>
              {savedViews.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </Select>
          )}
        </div>
      </div>

      {/* KPI cards follow the filters; click one to apply its flag */}
      <div className={`grid grid-cols-2 ${report.showValue ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3`}>
        {report.showValue && kpi('Total Value (EGP)', money(report.kpis.totalValue), 'text-ink')}
        {kpi('Items Below Min', report.kpis.itemsBelowMin, 'text-yellow-700', 'Below Min')}
        {kpi('Batches Expiring Soon', report.kpis.batchesExpiringSoon, 'text-orange-600', 'Expiring Soon')}
        {kpi('Expired Batches', report.kpis.expiredBatches, 'text-safety-red', 'Expired')}
      </div>

      {report.lines.length === 0 ? (
        <EmptyState icon={<Layers />} title="No stock matches these filters" description="Change the filters, or tick Include zero stock." />
      ) : (
        <div className="bg-surface border border-border rounded overflow-auto max-h-[65vh]">
          <div className="flex justify-end px-3 py-1.5 border-b border-border text-[11px] gap-3 bg-canvas sticky left-0">
            <button type="button" className="text-accent hover:underline cursor-pointer" onClick={expandAll}>Expand all</button>
            <button type="button" className="text-accent hover:underline cursor-pointer" onClick={() => setOpen(new Set())}>Collapse all</button>
          </div>
          <table className="w-full text-xs text-left">
            <thead className="bg-canvas border-b border-border text-body uppercase font-bold sticky top-0 z-10">
              <tr>
                <th className="px-3 py-2.5">{filters.groupBy === 'item' ? 'Item / Location / Variant / Batch / Serial' : 'Location / Item / Variant / Batch / Serial'}</th>
                <th className="px-3 py-2.5 text-right">On Hand</th>
                <th className="px-3 py-2.5 text-right">Pending In</th>
                <th className="px-3 py-2.5 text-right">Pending Out</th>
                {showValue && <th className="px-3 py-2.5 text-right">Value</th>}
                <th className="px-3 py-2.5">Flags</th>
                <th className="px-3 py-2.5">Batch details</th>
              </tr>
            </thead>
            <tbody>{tree.map(n => renderNode(n, 0))}</tbody>
            <tfoot className="sticky bottom-0 bg-canvas border-t-2 border-border font-bold">
              <tr>
                <td className="px-3 py-2.5">Total ({report.lines.length} lines)</td>
                <td className="px-3 py-2.5 text-right font-mono">{report.lines.reduce((s, l) => s + l.onHand, 0)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{report.isPast ? '' : report.lines.reduce((s, l) => s + l.pendingIn, 0)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{report.isPast ? '' : report.lines.reduce((s, l) => s + l.pendingOut, 0)}</td>
                {showValue && <td className="px-3 py-2.5 text-right font-mono">{money(report.kpis.totalValue)}</td>}
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-[11px] text-body">Click a batch line to open its Stock Card. Pending In = Goods Receipt and Stock IN waiting for approval; Pending Out = Stock OUT waiting for approval. Neither changes On Hand.</p>
    </div>
  );
}
