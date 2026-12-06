import * as React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { EmptyState } from '../components/ui/EmptyState';
import { exportTablePdf } from '../lib/pdfService';
import { downloadXlsx } from '../lib/xlsxExport';
import { buildStockCard, defaultCardRange, documentRoute, scopedLocations } from '../lib/stockReport';
import { Download, FileText, History } from 'lucide-react';

/** Stock Card: every movement behind a balance, with a running balance. Opened from a report line or from the menu. */
export default function StockCard() {
  const [params] = useSearchParams();
  const st = usePPEStore();
  const { currentUser, ppeItems, locations } = st;
  const range = defaultCardRange();

  const [itemId, setItemId] = React.useState(params.get('item') || '');
  const [locationId, setLocationId] = React.useState(params.get('location') || '');
  const [variant, setVariant] = React.useState(params.get('variant') || '');
  const [batch, setBatch] = React.useState(params.get('batch') || '');
  const [from, setFrom] = React.useState(params.get('from') || range.from);
  const [to, setTo] = React.useState(params.get('to') || range.to);

  const mine = scopedLocations(locations, currentUser);
  const rows = React.useMemo(
    () => buildStockCard(st, currentUser, { ppeItemId: itemId || undefined, locationIds: locationId ? [locationId] : [], variantKey: variant || undefined, batchNo: batch || undefined, from, to }),
    [st.ledger, st.locations, st.employees, currentUser, itemId, locationId, variant, batch, from, to] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const headers = ['Date', 'Document Type', 'Reference', 'Location', 'Batch', 'In', 'Out', 'Running Balance', 'Employee', 'Done by', 'Approved by'];
  const table = rows.map(r => [r.broughtForward ? r.date : format(new Date(r.date), 'yyyy-MM-dd HH:mm'), r.docType, r.reference, r.location, r.batch, r.qtyIn || '', r.qtyOut || '', r.balance, r.employee, r.doneBy, r.approvedBy]);
  const itemName = ppeItems.find(p => p.id === itemId);
  const lines = [itemName ? `${itemName.itemCode} ${itemName.name}` : 'All items', locationId ? locations.find(l => l.id === locationId)?.name || '' : 'All my locations', batch ? `Batch ${batch}` : 'All batches', `${from} to ${to}`];

  return (
    <div className="space-y-4 pb-16">
      <PageHeader
        title="Stock Card"
        subtitle="Every approved movement behind a balance"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" disabled={rows.length === 0} onClick={() => downloadXlsx(`stock_card_${to}.xlsx`, 'Stock Card', headers, table, ['Stock Card', ...lines])}><Download className="w-4 h-4 mr-2" /> Excel</Button>
            <Button variant="secondary" onClick={() => exportTablePdf({ title: 'Stock Card', subtitle: lines.join(' · '), headers, rows: table, printedBy: currentUser.name, headerLines: lines })}><FileText className="w-4 h-4 mr-2" /> PDF</Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-3 bg-surface border border-border rounded p-3 text-xs">
        <Select value={itemId} onChange={e => setItemId(e.target.value)} className="w-56" aria-label="Item">
          <option value="">All items</option>
          {ppeItems.filter(p => !p.deletedAt).map(p => <option key={p.id} value={p.id}>{p.itemCode} {p.name}</option>)}
        </Select>
        <Select value={locationId} onChange={e => setLocationId(e.target.value)} className="w-48" aria-label="Location">
          <option value="">{currentUser.role === 'Store Keeper' ? 'My locations' : 'All locations'}</option>
          {mine.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
        <Input value={variant} onChange={e => setVariant(e.target.value)} placeholder="Variant (e.g. Red / M)" className="w-40" aria-label="Variant" />
        <Input value={batch} onChange={e => setBatch(e.target.value)} placeholder="Batch No" className="w-36" aria-label="Batch" />
        <label className="flex items-center gap-1.5 font-semibold text-body">From <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-36" /></label>
        <label className="flex items-center gap-1.5 font-semibold text-body">To <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="w-36" /></label>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={<History />} title="No movements in this period" />
      ) : (
        <div className="bg-surface border border-border rounded overflow-auto max-h-[65vh]">
          <table className="w-full text-xs text-left">
            <thead className="bg-canvas border-b border-border text-body uppercase font-bold sticky top-0">
              <tr>{headers.map(h => <th key={h} className={`px-3 py-2.5 ${['In', 'Out', 'Running Balance'].includes(h) ? 'text-right' : ''}`}>{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map(r => {
                const route = documentRoute(r.docType, r.documentId);
                return (
                  <tr key={r.key} className={r.broughtForward ? 'bg-canvas font-semibold' : 'hover:bg-canvas/50'}>
                    <td className="px-3 py-2 whitespace-nowrap">{r.broughtForward ? r.date : format(new Date(r.date), 'yyyy-MM-dd HH:mm')}</td>
                    <td className="px-3 py-2">{r.docType}</td>
                    <td className="px-3 py-2 font-mono">{route && r.reference ? <Link to={route} className="text-accent hover:underline">{r.reference}</Link> : r.reference}</td>
                    <td className="px-3 py-2">{r.location}</td>
                    <td className="px-3 py-2 font-mono">{r.batch}</td>
                    <td className="px-3 py-2 text-right font-mono text-safety-green">{r.qtyIn || ''}</td>
                    <td className="px-3 py-2 text-right font-mono text-safety-red">{r.qtyOut || ''}</td>
                    <td className="px-3 py-2 text-right font-mono font-bold">{r.balance}</td>
                    <td className="px-3 py-2">{r.employee}</td>
                    <td className="px-3 py-2">{r.doneBy}</td>
                    <td className="px-3 py-2">{r.approvedBy}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-body">Only approved or applied documents appear. A Draft or Pending document writes nothing until it is approved.</p>
    </div>
  );
}
