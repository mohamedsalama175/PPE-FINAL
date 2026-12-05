import * as React from 'react';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { DataTable } from '../components/ui/DataTable';
import { FilterBar } from '../components/ui/FilterBar';
import { Select } from '../components/ui/Select';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { downloadCsv } from '../lib/excelService';
import { exportTablePdf } from '../lib/pdfService';
import { Download, FileText, Scale } from 'lucide-react';
import { endOfMonth, format, startOfMonth } from 'date-fns';

/** BD-I519: approved count variances only, separate from Stock IN / OUT. */
export default function CountVariance() {
  const { stockAdjustments, ppeItems, locations, employees, currentUser } = usePPEStore();
  const [from, setFrom] = React.useState(format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [to, setTo] = React.useState(format(endOfMonth(new Date()), 'yyyy-MM-dd'));
  const [locationId, setLocationId] = React.useState('');
  const [itemId, setItemId] = React.useState('');
  const [kind, setKind] = React.useState<'all' | 'shortage' | 'surplus'>('all');

  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocations = React.useMemo(
    () => (isStoreKeeper ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) : locations),
    [isStoreKeeper, locations, currentUser.id]
  );
  const myIds = React.useMemo(() => new Set(myLocations.map(l => l.id)), [myLocations]);

  const nameOf = (id?: string) => employees.find(e => e.id === id)?.name || id || '-';

  const rows = React.useMemo(() => {
    const start = new Date(from + 'T00:00:00').getTime();
    const end = new Date(to + 'T23:59:59').getTime();
    return stockAdjustments
      .filter(a => a.type === 'COUNT' && a.status === 'approved') // pending and rejected never appear
      .filter(a => !isStoreKeeper || myIds.has(a.locationId))
      .filter(a => {
        const t = new Date(a.reviewedAt || a.createdAt).getTime();
        return t >= start && t <= end;
      })
      .filter(a => !locationId || a.locationId === locationId)
      .filter(a => !itemId || a.ppeItemId === itemId)
      .filter(a => kind === 'all' || (kind === 'shortage' ? a.quantityDelta < 0 : a.quantityDelta > 0))
      .map(a => ({
        a,
        item: ppeItems.find(p => p.id === a.ppeItemId),
        loc: locations.find(l => l.id === a.locationId),
        value: a.unitCost === undefined || a.unitCost === null ? null : a.quantityDelta * a.unitCost, // no cost: dash, quantity still counted
      }))
      .sort((x, y) => new Date(y.a.reviewedAt || y.a.createdAt).getTime() - new Date(x.a.reviewedAt || x.a.createdAt).getTime());
  }, [stockAdjustments, ppeItems, locations, from, to, locationId, itemId, kind, isStoreKeeper, myIds]);

  const totals = React.useMemo(() => {
    const shortage = rows.filter(r => r.a.quantityDelta < 0).reduce((s, r) => s + -r.a.quantityDelta, 0);
    const surplus = rows.filter(r => r.a.quantityDelta > 0).reduce((s, r) => s + r.a.quantityDelta, 0);
    const net = rows.reduce((s, r) => s + (r.value || 0), 0);
    return { count: rows.length, shortage, surplus, net };
  }, [rows]);

  const headers = ['Reference', 'Date', 'Location', 'Item', 'Variant', 'Batch', 'System Qty', 'Counted Qty', 'Difference', 'Value', 'Submitted By', 'Approved By', 'Reason'];
  const table = rows.map(({ a, item, loc, value }) => [
    a.reference, format(new Date(a.reviewedAt || a.createdAt), 'yyyy-MM-dd'), loc?.name || a.locationId, item ? `${item.name} (${item.itemCode})` : a.ppeItemId,
    a.variantKey || '-', a.batchNumber, a.systemQty ?? '', a.countedQty ?? '', a.quantityDelta, value === null ? '-' : value.toFixed(2), nameOf(a.submittedBy), nameOf(a.reviewedBy), a.reason,
  ]);
  const totalList: [string, string | number][] = [
    ['Adjustments', totals.count], ['Total shortage', totals.shortage], ['Total surplus', totals.surplus], ['Net value (EGP)', totals.net.toFixed(2)],
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock Count Variance (BD-I519)"
        subtitle="Approved count differences only. Receipts, issues, damage and expiry are not here."
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" disabled={rows.length === 0} onClick={() => downloadCsv('count_variance', headers, table)}><Download className="w-4 h-4 mr-2" /> Excel (CSV)</Button>
            <Button variant="secondary" onClick={() => exportTablePdf({ title: 'Stock Count Variance Report', subtitle: `${from} to ${to}`, headers, rows: table, totals: totalList })}><FileText className="w-4 h-4 mr-2" /> PDF</Button>
          </div>
        }
      />

      <FilterBar>
        <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-40" aria-label="From" />
        <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="w-40" aria-label="To" />
        <Select value={locationId} onChange={e => setLocationId(e.target.value)} className="w-48">
          <option value="">{isStoreKeeper ? 'My locations' : 'All locations'}</option>
          {myLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
        <Select value={itemId} onChange={e => setItemId(e.target.value)} className="w-56">
          <option value="">All items</option>
          {ppeItems.filter(p => !p.deletedAt).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select value={kind} onChange={e => setKind(e.target.value as typeof kind)} className="w-36">
          <option value="all">All</option>
          <option value="shortage">Shortage</option>
          <option value="surplus">Surplus</option>
        </Select>
      </FilterBar>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {totalList.map(([k, v]) => (
          <div key={k} className="p-3 bg-surface border border-border rounded">
            <div className="text-[10px] font-bold uppercase tracking-wider text-body">{k}</div>
            <div className={`text-xl font-bold ${k === 'Total shortage' ? 'text-safety-red' : k === 'Total surplus' ? 'text-safety-green' : 'text-ink'}`}>{v}</div>
          </div>
        ))}
      </div>

      <DataTable
        data={rows}
        keyExtractor={r => r.a.id}
        emptyState={<EmptyState icon={<Scale />} title="No count variances for this period" />}
        columns={[
          { key: 'ref', header: 'Reference', render: r => <span className="font-mono text-xs">{r.a.reference}</span> },
          { key: 'date', header: 'Date', render: r => format(new Date(r.a.reviewedAt || r.a.createdAt), 'yyyy-MM-dd') },
          { key: 'loc', header: 'Location', render: r => r.loc?.name || r.a.locationId },
          { key: 'item', header: 'Item / Batch', render: r => (
            <div><div className="font-medium">{r.item?.name || r.a.ppeItemId}</div><div className="text-[11px] font-mono text-body">{r.a.variantKey ? `${r.a.variantKey} · ` : ''}{r.a.batchNumber}</div></div>
          )},
          { key: 'sys', header: 'System', render: r => r.a.systemQty ?? '-' },
          { key: 'cnt', header: 'Counted', render: r => r.a.countedQty ?? '-' },
          { key: 'diff', header: 'Difference', render: r => (
            <span className={`font-bold ${r.a.quantityDelta < 0 ? 'text-safety-red' : 'text-safety-green'}`}>{r.a.quantityDelta > 0 ? '+' : ''}{r.a.quantityDelta}</span>
          )},
          { key: 'val', header: 'Value', render: r => (r.value === null ? '-' : r.value.toFixed(2)) },
          { key: 'by', header: 'Submitted / Approved', render: r => <div className="text-xs"><div>{nameOf(r.a.submittedBy)}</div><div className="text-body">{nameOf(r.a.reviewedBy)}</div></div> },
          { key: 'reason', header: 'Reason', render: r => <span className="text-xs">{r.a.reason}</span> },
        ]}
      />
    </div>
  );
}
