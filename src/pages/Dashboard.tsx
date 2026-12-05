import * as React from 'react';
import { usePPEStore } from '../store/useStore';
import { useTranslation } from '../i18n/useTranslation';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { PageHeader } from '../components/layout/PageHeader';
import { DataTable } from '../components/ui/DataTable';
import { StatusBadge } from '../components/ui/StatusBadge';
import { Link, useNavigate } from 'react-router-dom';
import {
  PackageX, PackageMinus, Clock, AlertTriangle, ClipboardList,
  PackageSearch, TrendingUp, BarChart3, Briefcase, ArrowRight, CheckCircle2, X
} from 'lucide-react';
import { format, subDays } from 'date-fns';
import { MovementTrendChart, Layer, LAYER_COLORS } from '../components/charts/MovementTrendChart';
import { dailyMovements, topKits, lowStockAlerts, replacementSummary, KitPeriod } from '../lib/dashboardData';

export default function Dashboard() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { currentUser, stockBalances, ppeItems, stockAdjustments, issuances, issuanceReturns, scrapEntries, batches, locations, kits, employees, moduleSettings, getUnitSymbol } = usePPEStore();

  const [activeTab, setActiveTab] = React.useState<'overview' | 'movements' | 'capacity' | 'kits'>('overview');

  // Tab 1 (BD-I490) controls: Last 30 / Last 90 / Custom, default 30 days
  const [range, setRange] = React.useState<'30' | '90' | 'custom'>('30');
  const [customFrom, setCustomFrom] = React.useState(format(subDays(new Date(), 14), 'yyyy-MM-dd'));
  const [customTo, setCustomTo] = React.useState(format(new Date(), 'yyyy-MM-dd'));
  const [visibleLayers, setVisibleLayers] = React.useState<Record<Layer, boolean>>({ issued: true, returned: true, scrapped: true });

  // Tab 2 (BD-I491) and Tab 3 (BD-I492) controls
  const [selectedLocationId, setSelectedLocationId] = React.useState<string | null>(null);
  const [kitPeriod, setKitPeriod] = React.useState<KitPeriod>('week');

  // Store Keepers only see their assigned locations
  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocationIds = React.useMemo(() => new Set(
    (isStoreKeeper ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) : locations).map(l => l.id)
  ), [currentUser.id, isStoreKeeper, locations]);

  const scopedBalances = stockBalances.filter(b => myLocationIds.has(b.locationId));
  const scopedAdjustments = stockAdjustments.filter(a => myLocationIds.has(a.locationId));
  const scopedIssuances = issuances.filter(i => myLocationIds.has(i.locationId));

  const totalValuation = React.useMemo(
    () => batches.filter(b => myLocationIds.has(b.locationId) && b.status !== 'Scrapped').reduce((sum, b) => sum + b.availableQty * (b.costPerUnit || 0), 0),
    [batches, myLocationIds]
  );

  // BD-I466: Available below the Reorder Level of the location
  const lowAlerts = React.useMemo(() => lowStockAlerts(ppeItems, locations, stockBalances, myLocationIds), [ppeItems, locations, stockBalances, myLocationIds]);
  const outOfStockCount = scopedBalances.filter(b => b.quantityOnHand - (b.quarantinedOnHand || 0) <= 0).length;
  const pendingAdjustments = scopedAdjustments.filter(a => a.status === 'pending').length;
  const openLoans = scopedIssuances.filter(i => i.isLoan && i.status === 'issued').length;

  // BD-I473: Upcoming (yellow) and Overdue (red) until the item is replaced or returned
  const due = React.useMemo(
    () => replacementSummary(scopedIssuances, ppeItems, locations, moduleSettings, id => {
      const e = employees.find(x => x.id === id);
      return !!e && e.active && e.status !== 'Terminated' && e.status !== 'Transferred';
    }),
    [scopedIssuances, ppeItems, locations, moduleSettings, employees]
  );

  const statCards = [
    { label: t('outOfStock'), count: outOfStockCount, icon: PackageX, color: 'text-safety-red', link: '/stock?filter=out_of_stock' },
    { label: t('lowStock'), count: lowAlerts.length, icon: PackageMinus, color: 'text-safety-amber-signal', link: '/stock?filter=low_stock' },
    { label: 'Replacements Overdue', count: due.overdue, icon: Clock, color: 'text-safety-red', link: '/replacements-due' },
    { label: 'Replacements Upcoming', count: due.upcoming, icon: Clock, color: 'text-yellow-600', link: '/replacements-due' },
    { label: 'Pending Adjustments', count: pendingAdjustments, icon: ClipboardList, color: 'text-accent', link: '/stock/adjustments' },
    { label: t('openLoans'), count: openLoans, icon: PackageSearch, color: 'text-ink', link: '/issuances/open-loans' },
  ];

  // TAB 1 (BD-I490)
  const movementDays = React.useMemo(() => {
    const to = range === 'custom' ? new Date(customTo + 'T00:00:00') : new Date();
    const from = range === 'custom' ? new Date(customFrom + 'T00:00:00') : subDays(to, Number(range) - 1);
    if (from > to) return [];
    return dailyMovements(from, to, issuances, issuanceReturns, scrapEntries, myLocationIds);
  }, [range, customFrom, customTo, issuances, issuanceReturns, scrapEntries, myLocationIds]);

  // TAB 2 (BD-I491): Available / Reserved (held in quarantine) / Empty, by location
  const locationCapacityData = React.useMemo(() => {
    return locations.filter(l => myLocationIds.has(l.id)).map(loc => {
      const capacity = loc.capacityUnits || 500;
      const rows = stockBalances.filter(b => b.locationId === loc.id);
      const onHand = rows.reduce((s, b) => s + b.quantityOnHand, 0);
      const reserved = rows.reduce((s, b) => s + (b.quarantinedOnHand || 0), 0);
      const available = Math.max(0, onHand - reserved);
      const empty = Math.max(0, capacity - onHand);
      const pct = Math.round((onHand / capacity) * 100);
      return { loc, capacity, available, reserved, empty, onHand, pct, over: onHand > capacity, near: pct >= 90 && onHand <= capacity };
    });
  }, [locations, myLocationIds, stockBalances]);

  const selectedLocationStock = React.useMemo(() => {
    if (!selectedLocationId) return [];
    return stockBalances
      .filter(b => b.locationId === selectedLocationId && b.quantityOnHand > 0)
      .map(b => ({ ...b, item: ppeItems.find(p => p.id === b.ppeItemId) }));
  }, [selectedLocationId, stockBalances, ppeItems]);

  // TAB 3 (BD-I492)
  const topKitList = React.useMemo(
    () => topKits(kits, issuances, stockBalances, myLocationIds, kitPeriod),
    [kits, issuances, stockBalances, myLocationIds, kitPeriod]
  );

  if (currentUser.role === 'Employee') {
    return (
      <div>
        <PageHeader title={t('dashboard')} />
        <div className="bg-surface p-8 rounded-lg border border-border text-center">
          <p className="text-body mb-4">You are logged in with Employee access permissions.</p>
          <Button onClick={() => navigate('/my-ppe')}>View My Issued PPE</Button>
        </div>
      </div>
    );
  }

  const tabBtn = (id: typeof activeTab, label: React.ReactNode) => (
    <button
      onClick={() => setActiveTab(id)}
      className={`px-4 py-2.5 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 cursor-pointer flex items-center gap-1.5 ${activeTab === id ? 'border-accent text-accent' : 'border-transparent text-body hover:text-ink'}`}
    >{label}</button>
  );

  return (
    <div className="space-y-6 pb-20">
      <PageHeader
        title={t('dashboard')}
        subtitle="Real-time HSE inventory intelligence, trend analysis, and equipment compliance"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => navigate('/issuances/new-kit')}>
              <Briefcase className="w-4 h-4 mr-1.5" /> Issue Kit
            </Button>
            <Button onClick={() => navigate('/issuances/new')}>Issue Single PPE</Button>
          </div>
        }
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        {statCards.map((stat, idx) => (
          <Link key={idx} to={stat.link} className="p-3.5 bg-surface border border-border rounded hover:bg-canvas transition-colors flex flex-col justify-between">
            <div className="text-[11px] font-bold text-body uppercase tracking-wider mb-2 flex items-center justify-between gap-1">
              <span>{stat.label}</span>
              <stat.icon className={`w-3.5 h-3.5 shrink-0 ${stat.color}`} />
            </div>
            <div className={`text-2xl font-bold ${stat.color}`}>{String(stat.count).padStart(2, '0')}</div>
          </Link>
        ))}
        <div className="p-3.5 bg-surface border border-border rounded flex flex-col justify-between">
          <div className="text-[11px] font-bold text-body uppercase tracking-wider mb-1">Total Valuation</div>
          <div className="text-base font-bold text-ink">EGP {totalValuation.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
          <div className="text-[10px] text-body">Available stock</div>
        </div>
      </div>

      <div className="flex border-b border-border bg-surface rounded-t px-4 pt-2 gap-2 overflow-x-auto">
        {tabBtn('overview', 'Alerts & Activity')}
        {tabBtn('movements', <><TrendingUp className="w-3.5 h-3.5" /> Movement Trends</>)}
        {tabBtn('capacity', <><BarChart3 className="w-3.5 h-3.5" /> Location Capacity</>)}
        {tabBtn('kits', <><Briefcase className="w-3.5 h-3.5" /> Top Job Kits</>)}
      </div>

      {/* OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-surface border border-border rounded flex flex-col h-full shadow-sm">
            <div className="p-4 border-b border-border flex justify-between items-center bg-canvas">
              <h3 className="text-xs font-bold uppercase tracking-wider text-body flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-safety-amber-signal" />
                Low Stock Alerts (Available below reorder level)
              </h3>
              <span className="text-[11px] font-semibold text-safety-amber-signal bg-amber-50 px-2 py-0.5 rounded border border-amber-200">{lowAlerts.length} Action Needed</span>
            </div>
            <div className="flex-1 overflow-auto max-h-80 divide-y divide-border">
              {lowAlerts.length === 0 ? (
                <div className="p-8 text-center text-body">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-safety-green" />
                  <p className="text-xs">All equipment levels are above reorder thresholds.</p>
                </div>
              ) : lowAlerts.map((a, idx) => (
                <div key={idx} className="p-3.5 hover:bg-canvas transition-colors flex justify-between items-center text-xs">
                  <div>
                    <div className="font-semibold text-ink">{a.item.name}</div>
                    <div className="text-body font-mono text-[11px]">{a.item.itemCode} &middot; {a.location.name}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold text-safety-red">{a.available} {getUnitSymbol(a.item.id)}</div>
                    <div className="text-[10px] text-body">Reorder: {a.level}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-surface border border-border rounded flex flex-col h-full shadow-sm">
            <div className="p-4 border-b border-border flex justify-between items-center bg-canvas">
              <h3 className="text-xs font-bold uppercase tracking-wider text-body">Recent Operations Log</h3>
              <Link to="/issuances" className="text-xs font-semibold text-accent hover:underline">View All &rarr;</Link>
            </div>
            <div className="flex-1 overflow-auto max-h-80">
              <DataTable
                data={scopedIssuances.slice(0, 5)}
                keyExtractor={(item) => item.id}
                columns={[
                  { key: 'ref', header: 'Reference', render: (i) => <span className="font-mono text-xs font-semibold">{i.reference || i.id}</span> },
                  { key: 'date', header: 'Date', render: (i) => format(new Date(i.issueDate), 'MMM d') },
                  { key: 'qty', header: 'Qty', render: (i) => <span className="font-bold">{i.quantity} {getUnitSymbol(i.ppeItemId)}</span> },
                  { key: 'status', header: 'Status', render: (i) => <StatusBadge status={i.status === 'issued' ? 'info' : 'success'} label={i.status} /> }
                ]}
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 1 (BD-I490): Interactive Stock Movement Trend */}
      {activeTab === 'movements' && (
        <div className="bg-surface border border-border rounded-lg p-6 shadow-sm space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <h3 className="font-bold text-sm text-ink uppercase tracking-wider flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-accent" /> Stock Movement Trend
              </h3>
              <p className="text-xs text-body mt-0.5">Issued, Returned and Scrapped units per day. Drag across the chart to zoom.</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex border border-border rounded overflow-hidden text-xs font-semibold">
                {([['30', 'Last 30 Days'], ['90', 'Last 90 Days'], ['custom', 'Custom']] as const).map(([k, label]) => (
                  <button key={k} onClick={() => setRange(k)} className={`px-3 py-1.5 cursor-pointer ${range === k ? 'bg-accent text-white' : 'bg-surface text-body'}`}>{label}</button>
                ))}
              </div>
              {range === 'custom' && (
                <div className="flex items-center gap-1">
                  <Input type="date" value={customFrom} max={customTo} onChange={e => setCustomFrom(e.target.value)} className="w-36" aria-label="From" />
                  <Input type="date" value={customTo} min={customFrom} onChange={e => setCustomTo(e.target.value)} className="w-36" aria-label="To" />
                </div>
              )}
              <div className="flex items-center gap-2 text-xs">
                {(['issued', 'returned', 'scrapped'] as Layer[]).map(l => (
                  <button
                    key={l}
                    onClick={() => setVisibleLayers(prev => ({ ...prev, [l]: !prev[l] }))}
                    className={`px-2.5 py-1 rounded border flex items-center gap-1.5 cursor-pointer font-bold transition-all capitalize ${visibleLayers[l] ? 'bg-surface border-border text-ink' : 'bg-gray-100 border-gray-200 text-gray-400 line-through'}`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: LAYER_COLORS[l] }} /> {l}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="pt-6">
            <MovementTrendChart days={movementDays} visible={visibleLayers} />
          </div>
        </div>
      )}

      {/* TAB 2 (BD-I491): Location Capacity Stacked Bar, click a bar to filter the stock list below */}
      {activeTab === 'capacity' && (
        <div className="space-y-6">
          <div className="bg-surface border border-border rounded-lg p-5 shadow-sm space-y-4">
            <div className="border-b border-border pb-3">
              <h3 className="font-bold text-sm text-ink uppercase tracking-wider flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-accent" /> Location Capacity
              </h3>
              <p className="text-xs text-body mt-0.5">
                Available / Reserved (held in quarantine) / Empty space. Click a bar to filter the stock list below.
                {isStoreKeeper && ' Only your assigned locations are shown.'}
              </p>
            </div>
            <div className="space-y-3">
              {locationCapacityData.map(({ loc, capacity, available, reserved, empty, onHand, pct, over, near }) => {
                const selected = selectedLocationId === loc.id;
                const w = (v: number) => `${Math.min(100, (v / Math.max(capacity, onHand)) * 100)}%`;
                return (
                  <button
                    type="button"
                    key={loc.id}
                    onClick={() => setSelectedLocationId(selected ? null : loc.id)}
                    className={`w-full text-start p-3.5 rounded border transition-all cursor-pointer ${selected ? 'border-accent bg-accent/5 ring-2 ring-accent' : 'border-border bg-canvas/40 hover:bg-canvas'}`}
                  >
                    <div className="flex justify-between items-center mb-1.5">
                      <div>
                        <span className="font-bold text-xs text-ink">{loc.name}</span>
                        <span className="text-[11px] text-body ml-2 font-mono">({loc.code} &middot; {loc.site})</span>
                      </div>
                      <span className={`text-xs font-bold font-mono ${over ? 'text-safety-red' : near ? 'text-safety-amber-signal' : 'text-ink'}`}>
                        {pct}% full {over && '· OVER CAPACITY'}{near && '· NEAR CAPACITY'}
                      </span>
                    </div>
                    <div className="w-full h-4 bg-gray-200 rounded overflow-hidden flex">
                      <div style={{ width: w(available) }} className={`h-full ${over ? 'bg-safety-red' : near ? 'bg-orange-500' : 'bg-safety-green'}`} title={`Available: ${available} units (${Math.round((available / capacity) * 100)}% of capacity)`} />
                      <div style={{ width: w(reserved) }} className="h-full bg-safety-amber-signal" title={`Reserved: ${reserved} units (${Math.round((reserved / capacity) * 100)}% of capacity)`} />
                      <div style={{ width: w(empty) }} className="h-full bg-gray-200" title={`Empty space: ${empty} units`} />
                    </div>
                    <div className="flex justify-between text-[10px] text-body mt-1.5 font-mono">
                      <span>Available: {available}</span><span>Reserved: {reserved}</span><span>Empty: {empty}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-surface border border-border rounded-lg p-5 shadow-sm">
            <div className="flex items-center justify-between border-b border-border pb-3 mb-3">
              <div>
                <h4 className="font-bold text-xs text-ink uppercase tracking-wider">
                  Stock Levels {selectedLocationId ? `· ${locations.find(l => l.id === selectedLocationId)?.name}` : '· all my locations'}
                </h4>
                <p className="text-[11px] text-body">{selectedLocationId ? 'Filtered by the selected bar' : 'Click a bar above to filter'}</p>
              </div>
              {selectedLocationId && (
                <button type="button" onClick={() => setSelectedLocationId(null)} className="flex items-center gap-1 text-xs font-semibold text-accent hover:underline cursor-pointer">
                  <X className="w-3.5 h-3.5" /> Clear filter
                </button>
              )}
            </div>
            <div className="overflow-auto max-h-96">
              <table className="w-full text-left text-xs">
                <thead className="bg-canvas border-b border-border text-body uppercase font-bold sticky top-0">
                  <tr><th className="p-2">Item</th>{!selectedLocationId && <th className="p-2">Location</th>}<th className="p-2 text-right">Available</th><th className="p-2 text-right">On Hand</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(selectedLocationId ? selectedLocationStock : scopedBalances.filter(b => b.quantityOnHand > 0).map(b => ({ ...b, item: ppeItems.find(p => p.id === b.ppeItemId) }))).map(b => (
                    <tr key={b.id} className="hover:bg-canvas/50">
                      <td className="p-2"><div className="font-semibold text-ink">{b.item?.name || b.ppeItemId}</div><div className="text-[10px] text-body font-mono">{b.item?.itemCode}</div></td>
                      {!selectedLocationId && <td className="p-2">{locations.find(l => l.id === b.locationId)?.name}</td>}
                      <td className="p-2 text-right font-bold text-safety-green">{Math.max(0, b.quantityOnHand - (b.quarantinedOnHand || 0))}</td>
                      <td className="p-2 text-right font-bold text-ink">{b.quantityOnHand} {getUnitSymbol(b.ppeItemId)}</td>
                    </tr>
                  ))}
                  {selectedLocationId && selectedLocationStock.length === 0 && (
                    <tr><td colSpan={3} className="p-6 text-center text-body italic">No stock at this location.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3 (BD-I492): Top Job Kits, click a bar to open the kit issue pre-filled */}
      {activeTab === 'kits' && (
        <div className="bg-surface border border-border rounded-lg p-6 shadow-sm space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-border pb-3">
            <div>
              <h3 className="font-bold text-sm text-ink uppercase tracking-wider flex items-center gap-2"><Briefcase className="w-4 h-4 text-accent" /> Top 5 Job Kits Issued</h3>
              <p className="text-xs text-body mt-0.5">Tap a kit to open the issue screen with it pre-selected.</p>
            </div>
            <div className="flex border border-border rounded overflow-hidden text-xs font-semibold">
              {([['today', 'Today'], ['week', 'This Week'], ['month', 'This Month']] as const).map(([k, label]) => (
                <button key={k} onClick={() => setKitPeriod(k)} className={`px-3 py-1.5 cursor-pointer ${kitPeriod === k ? 'bg-accent text-white' : 'bg-surface text-body'}`}>{label}</button>
              ))}
            </div>
          </div>

          {topKitList.length === 0 ? (
            <div className="p-8 text-center text-body text-sm">No kit issuance data for this period.</div>
          ) : (
            <div className="space-y-2">
              {topKitList.map(({ kit, issueCount, itemsOut, state }) => {
                const max = topKitList[0].issueCount;
                const disabled = state === 'out';
                return (
                  <button
                    type="button"
                    key={kit.id}
                    disabled={disabled}
                    title={disabled ? 'Insufficient stock to issue this kit.' : 'Click to Issue'}
                    onClick={() => navigate(`/issuances/new-kit?kitId=${kit.id}`)}
                    className={`w-full text-start p-3 rounded border flex items-center gap-4 transition-colors ${disabled ? 'bg-gray-100 border-border opacity-60 cursor-not-allowed' : 'bg-canvas/40 border-border hover:bg-canvas hover:border-accent cursor-pointer'}`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="font-bold text-sm text-ink truncate">{kit.name}</span>
                        <span className="text-xs font-mono font-bold text-accent shrink-0">{issueCount} issued</span>
                      </div>
                      <div className="h-3 bg-gray-200 rounded overflow-hidden"><div className={`h-full ${disabled ? 'bg-gray-400' : 'bg-accent'}`} style={{ width: `${(issueCount / max) * 100}%` }} /></div>
                      {state === 'partial' && (
                        <span className="inline-block mt-1.5 text-[11px] font-bold text-safety-amber-signal bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">Partial issue: {itemsOut} item(s) out of stock</span>
                      )}
                      {state === 'out' && <span className="inline-block mt-1.5 text-[11px] font-bold text-safety-red">Insufficient stock to issue this kit.</span>}
                    </div>
                    {!disabled && <span className="hidden sm:flex items-center gap-1 text-xs font-semibold text-accent shrink-0">Click to Issue <ArrowRight className="w-3.5 h-3.5" /></span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
