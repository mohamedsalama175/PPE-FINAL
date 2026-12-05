import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { usePPEStore, KitLineInput, KitNotIssued } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { FormSection, FormGroup } from '../components/ui/FormSection';
import { Select } from '../components/ui/Select';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { SignatureModal } from '../components/ui/SignatureModal';
import { useToastStore } from '../store/toastStore';
import { AlertTriangle, X, CheckCircle2 } from 'lucide-react';
import { SerialPicker } from '../components/serials/SerialPicker';
import { format } from 'date-fns';
import { ReturnCondition } from '../store/stockRouting';

/** One editable line of the issue (BD-I468). The same item may appear under two kits, so state is keyed by the line. */
interface LineState {
  variantKey?: string;
  serialIds: string[];
  held: 'skip' | 'replace';
  replaceIssuanceId: string;
  replaceCondition: ReturnCondition;
  receipt: boolean;
}
const blankLine = (): LineState => ({ serialIds: [], held: 'skip', replaceIssuanceId: '', replaceCondition: 'good', receipt: true });

export default function IssueKitForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preselectedKitId = searchParams.get('kitId');
  const { kits, ppeItems, locations, employees, currentUser, issueKit, stockBalances, issuances, units, inStockSerials, activeHoldings, validateGenderMatch, serialUnits, jobPositions } = usePPEStore();
  const addToast = useToastStore(s => s.addToast);

  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocations = React.useMemo(() => isStoreKeeper ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) : locations, [isStoreKeeper, locations, currentUser.id]);
  const activeKits = React.useMemo(() => kits.filter(k => k.active && !k.deletedAt), [kits]);

  const [employeeId, setEmployeeId] = React.useState(employees.find(e => e.active)?.id || employees[0]?.id || '');
  const [locationId, setLocationId] = React.useState(myLocations[0]?.id || '');
  const [kitIds, setKitIds] = React.useState<string[]>(preselectedKitId ? [preselectedKitId] : []);
  const [lineState, setLineState] = React.useState<Record<string, LineState>>({});
  const [removed, setRemoved] = React.useState<Set<string>>(new Set()); // this issuance only, the Kit is not changed
  const [result, setResult] = React.useState<{ issued: number; notIssued: KitNotIssued[] } | null>(null);

  const [receiverSignature, setReceiverSignature] = React.useState('');
  const [storeKeeperSignature, setStoreKeeperSignature] = React.useState('');
  const [activeSigner, setActiveSigner] = React.useState<'receiver' | 'storeKeeper' | null>(null);

  const selectedEmployee = employees.find(e => e.id === employeeId);

  // PPE-035: suggest every active Kit of the employee's Job Position as soon as the employee is picked.
  React.useEffect(() => {
    if (preselectedKitId || !selectedEmployee) return;
    setKitIds(activeKits.filter(k => k.jobPositionId === selectedEmployee.jobPositionId).map(k => k.id));
    setRemoved(new Set());
    setLineState({});
  }, [employeeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleKit = (id: string) => {
    setKitIds(prev => prev.includes(id) ? prev.filter(k => k !== id) : [...prev, id]);
    setResult(null);
  };

  const sym = (unitId?: string) => units.find(u => u.id === unitId)?.symbol || '';
  const get = (lineId: string): LineState => lineState[lineId] || blankLine();
  const patch = (lineId: string, p: Partial<LineState>) => setLineState(prev => ({ ...prev, [lineId]: { ...(prev[lineId] || blankLine()), ...p } }));

  // Every line of every picked Kit, grouped by Kit.
  const lines = React.useMemo(() => {
    const out: { lineId: string; kitId: string; kitName: string; ppeItemId: string; qty: number; defaultVariant?: string }[] = [];
    for (const kid of kitIds) {
      const kit = activeKits.find(k => k.id === kid);
      if (!kit) continue;
      for (const ki of kit.items) {
        const lineId = `${kit.id}:${ki.id}`;
        if (removed.has(lineId)) continue;
        out.push({ lineId, kitId: kit.id, kitName: kit.name, ppeItemId: ki.ppeItemId, qty: ki.qty, defaultVariant: ki.variantKey });
      }
    }
    return out;
  }, [kitIds, activeKits, removed]);

  // Status of each line: stock is shared by lines of the same item, so count down as we go.
  const statuses = React.useMemo(() => {
    const left = new Map<string, number>();
    const pickedSerials = new Set<string>();
    return lines.map(ln => {
      const item = ppeItems.find(p => p.id === ln.ppeItemId);
      const st = lineState[ln.lineId] || blankLine();
      const held = activeHoldings(employeeId, ln.ppeItemId);
      const gender = validateGenderMatch(employeeId, ln.ppeItemId, st.variantKey);
      const inactive = !item || !item.active || !!item.deletedAt;
      let avail: number;
      let serialCandidates: ReturnType<typeof inStockSerials> = [];
      if (item?.serialTracked) {
        serialCandidates = inStockSerials(item.id, locationId).filter(u => !pickedSerials.has(u.id) || st.serialIds.includes(u.id));
        avail = serialCandidates.length;
        st.serialIds.forEach(id => pickedSerials.add(id));
      } else {
        if (!left.has(ln.ppeItemId)) {
          const bal = stockBalances.find(b => b.ppeItemId === ln.ppeItemId && b.locationId === locationId);
          left.set(ln.ppeItemId, bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0);
        }
        avail = left.get(ln.ppeItemId)!;
        left.set(ln.ppeItemId, Math.max(0, avail - ln.qty));
      }
      const skipped = held.length > 0 && st.held === 'skip';
      const blockedReason = inactive ? 'Inactive item: not issued' : !gender.valid ? 'Gender mismatch: not issued' : skipped ? 'Held: will be skipped' : '';
      const state: 'blocked' | 'full' | 'partial' | 'out' = blockedReason ? 'blocked' : avail >= ln.qty ? 'full' : avail > 0 ? 'partial' : 'out';
      return { ln, item, held, avail, state, blockedReason, serialCandidates, needed: item?.serialTracked ? Math.min(ln.qty, avail) : 0 };
    });
  }, [lines, lineState, ppeItems, employeeId, locationId, stockBalances, activeHoldings, validateGenderMatch, inStockSerials, serialUnits]);

  const issuable = statuses.filter(s => (s.state === 'full' || s.state === 'partial'));
  const serialsMissing = issuable.find(s => s.item?.serialTracked && s.needed > 0 && get(s.ln.lineId).serialIds.length !== s.needed);
  const replaceMissing = issuable.find(s => s.held.length > 0 && get(s.ln.lineId).held === 'replace' && !get(s.ln.lineId).replaceIssuanceId);

  // Pre-fill the size the employee received last time.
  const suggestedVariant = (ppeItemId: string, fallback?: string) =>
    issuances.find(i => i.employeeId === employeeId && i.ppeItemId === ppeItemId && i.variantKey)?.variantKey || fallback || '';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (kitIds.length === 0) { addToast('Pick at least one Kit.', 'error'); return; }
    if (issuable.length === 0 && !statuses.some(s => s.state === 'blocked')) {
      addToast('Cannot issue: every line is out of stock at this location.', 'error');
      return;
    }
    if (serialsMissing) { addToast(`${serialsMissing.item?.itemCode}: pick ${serialsMissing.needed} serial number(s), one per unit.`, 'error'); return; }
    if (replaceMissing) { addToast(`${replaceMissing.item?.itemCode}: choose which held item to replace.`, 'error'); return; }
    if (!receiverSignature || !storeKeeperSignature) { addToast('Both digital signatures (Store Keeper & Receiver) are required (Rule G7).', 'error'); return; }

    const payload: KitLineInput[] = statuses.map(({ ln, held }) => {
      const st = get(ln.lineId);
      const isHeld = held.length > 0;
      return {
        lineId: ln.lineId, kitId: ln.kitId, ppeItemId: ln.ppeItemId, qty: ln.qty,
        variantKey: st.variantKey ?? suggestedVariant(ln.ppeItemId, ln.defaultVariant),
        serialIds: st.serialIds.length ? st.serialIds : undefined,
        held: isHeld ? st.held : undefined,
        replaceIssuanceId: isHeld && st.held === 'replace' ? st.replaceIssuanceId : undefined,
        replaceCondition: st.replaceCondition,
        physicalReceiptConfirmed: st.replaceCondition === 'lost' ? false : st.receipt,
      };
    });

    const res = issueKit({ employeeId, locationId, quantity: 1, lines: payload, storeKeeperSignature, receiverSignature, issuedBy: currentUser.id });
    if (res.success) {
      addToast(`Kit issued: ${res.issuanceIds.length} issuance(s) in one transaction.`, 'success');
      if (res.notIssued.length === 0) navigate('/issuances');
      else setResult({ issued: res.issuanceIds.length, notIssued: res.notIssued });
    } else {
      addToast(res.message || 'Nothing was issued.', 'error');
      if (res.notIssued.length) setResult({ issued: 0, notIssued: res.notIssued });
    }
  };

  const itemName = (id: string) => ppeItems.find(p => p.id === id)?.name || id;
  const kitName = (id: string) => kits.find(k => k.id === id)?.name || id;

  // BD-I468: after the issue, list what could not be issued. No request is created.
  if (result) {
    return (
      <div className="max-w-3xl space-y-6 pb-20">
        <PageHeader title="Kit Issue Result" subtitle="Available lines were issued in one transaction. Missing lines are listed below; no request is created." onBack={() => navigate('/issuances')} />
        <div className="bg-surface border border-border rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-safety-green"><CheckCircle2 className="w-4 h-4" /> {result.issued} issuance(s) issued</div>
          {result.notIssued.length > 0 && (
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-body mb-2">Not issued</div>
              <ul className="divide-y divide-border border border-border rounded text-xs">
                {result.notIssued.map((n, i) => (
                  <li key={i} className="p-2.5 flex justify-between gap-3">
                    <span><span className="font-semibold text-ink">{itemName(n.ppeItemId)}</span> <span className="text-body">({kitName(n.kitId)})</span></span>
                    <span className="text-safety-amber-signal font-semibold">{n.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end"><Button onClick={() => navigate('/issuances')}>Done</Button></div>
        </div>
      </div>
    );
  }

  const SignatureBox = ({ who, sig }: { who: 'receiver' | 'storeKeeper'; sig: string }) => (
    <div className="border border-border rounded-lg p-4 flex flex-col items-center justify-center min-h-[140px] bg-canvas">
      <div className="text-xs font-bold uppercase tracking-wider text-body mb-3">{who === 'receiver' ? 'Receiver Signature' : 'Store Keeper Signature'}</div>
      {sig ? (
        <div className="flex flex-col items-center">
          <img src={sig} alt={who} className="h-14 max-w-[180px] border border-border rounded bg-white shadow-sm mb-2" />
          <button type="button" onClick={() => setActiveSigner(who)} className="text-[11px] text-accent hover:underline cursor-pointer">Redraw Signature</button>
        </div>
      ) : (
        <Button type="button" variant="secondary" size="sm" onClick={() => setActiveSigner(who)}>Tap to Sign ({who === 'receiver' ? 'Receiver' : 'Store Keeper'})</Button>
      )}
    </div>
  );

  // Group the lines by Kit for display.
  const grouped = kitIds.map(kid => ({ kid, rows: statuses.filter(s => s.ln.kitId === kid) })).filter(g => activeKits.some(k => k.id === g.kid));

  return (
    <div className="max-w-4xl space-y-6 pb-20">
      <PageHeader
        title="Issue Job Kit(s) (BD-I468)"
        subtitle="Kits suggested by job position, several kits at once, one transaction and one pair of signatures"
        onBack={() => navigate('/issuances')}
      />

      <form onSubmit={handleSubmit} className="space-y-6">
        <FormSection title="Recipient & Location">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Employee">
              <Select value={employeeId} onChange={e => { setEmployeeId(e.target.value); setResult(null); }}>
                {employees.filter(e => e.active).map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name} ({emp.employeeCode}) {emp.gender ? `· ${emp.gender}` : ''}</option>
                ))}
              </Select>
            </FormGroup>
            <FormGroup label="Issuing Location">
              <Select value={locationId} onChange={e => setLocationId(e.target.value)}>
                {myLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </FormGroup>
          </div>

          <div className="mt-4">
            <div className="text-xs font-bold text-body uppercase tracking-wider mb-2">
              Kits {selectedEmployee && <span className="normal-case font-normal">· suggested for {jobPositions.find(j => j.id === selectedEmployee.jobPositionId)?.name || 'this position'}</span>}
            </div>
            <div className="flex flex-wrap gap-2">
              {activeKits.map(k => {
                const on = kitIds.includes(k.id);
                const suggested = selectedEmployee?.jobPositionId === k.jobPositionId;
                return (
                  <label key={k.id} className={`flex items-center gap-2 px-3 py-1.5 border rounded cursor-pointer text-xs font-semibold ${on ? 'bg-accent/10 border-accent text-accent' : 'bg-surface border-border text-body hover:bg-canvas'}`}>
                    <input type="checkbox" checked={on} onChange={() => toggleKit(k.id)} className="w-3.5 h-3.5" />
                    {k.name}{suggested && <span className="text-[10px] font-bold uppercase">· match</span>}
                  </label>
                );
              })}
              {activeKits.length === 0 && <span className="text-xs text-body">No active kits.</span>}
            </div>
            {selectedEmployee && kitIds.length === 0 && (
              <p className="mt-2 text-[11px] text-body">This position has no active Kit: pick one above, or issue the items one by one.</p>
            )}
          </div>
        </FormSection>

        <FormSection title="Kit Lines" description="Lines are grouped by Kit. Remove a line with X for this issuance only (the Kit is not changed). Lines out of stock are listed as Not issued afterwards.">
          {grouped.length === 0 && <p className="text-xs text-body">Pick a Kit to see its lines.</p>}
          {grouped.map(({ kid, rows }) => (
            <div key={kid} className="mb-4 border border-border rounded overflow-hidden">
              <div className="px-3 py-2 bg-canvas border-b border-border text-xs font-bold uppercase tracking-wider text-ink">{kitName(kid)}</div>
              {rows.length === 0 && <div className="p-3 text-xs text-body">All lines removed.</div>}
              {rows.map(({ ln, item, held, avail, state, blockedReason, serialCandidates, needed }) => {
                const st = get(ln.lineId);
                const variant = st.variantKey ?? suggestedVariant(ln.ppeItemId, ln.defaultVariant);
                return (
                  <div key={ln.lineId} className="p-3 border-b border-border last:border-b-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <div className="flex-1 min-w-[160px]">
                        <div className="font-semibold text-ink">{item?.name || ln.ppeItemId}</div>
                        <div className="text-[10px] text-body font-mono">{item?.itemCode}</div>
                      </div>
                      {item?.hasSize && (
                        <Select value={variant} onChange={e => patch(ln.lineId, { variantKey: e.target.value })} className="w-32" aria-label="Variant">
                          <option value="">Size...</option>
                          {item.variantAttributeValueIds.map(v => <option key={v} value={v}>{v}</option>)}
                        </Select>
                      )}
                      <div className="w-24 text-center font-bold">{ln.qty} {sym(item?.unitId)}</div>
                      <div className="w-44 text-right font-semibold">
                        {state === 'blocked' ? <span className="text-safety-red">{blockedReason}</span>
                          : state === 'full' ? <span className="text-safety-green">✓ In stock ({avail})</span>
                          : state === 'partial' ? <span className="text-safety-amber-signal">Partial ({avail}/{ln.qty})</span>
                          : <span className="text-safety-red">Out of stock</span>}
                      </div>
                      <button type="button" aria-label="Remove line" title="Remove from this issuance" onClick={() => setRemoved(prev => new Set(prev).add(ln.lineId))} className="p-1 text-body hover:text-safety-red cursor-pointer">
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {held.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 p-2 bg-amber-50 border border-amber-200 rounded text-[11px]">
                        <AlertTriangle className="w-3.5 h-3.5 text-safety-amber-signal shrink-0" />
                        <span className="font-semibold text-safety-amber-signal">Already held ({held.length})</span>
                        <Select value={st.held} onChange={e => patch(ln.lineId, { held: e.target.value as 'skip' | 'replace', replaceIssuanceId: e.target.value === 'replace' ? (held[0]?.id || '') : '' })} className="w-28">
                          <option value="skip">Skip</option>
                          <option value="replace">Replace</option>
                        </Select>
                        {st.held === 'replace' && (
                          <>
                            <Select value={st.replaceIssuanceId} onChange={e => patch(ln.lineId, { replaceIssuanceId: e.target.value })} className="w-56">
                              <option value="">Which one...</option>
                              {held.map(h => {
                                const takenElsewhere = statuses.some(o => o.ln.lineId !== ln.lineId && get(o.ln.lineId).replaceIssuanceId === h.id);
                                return <option key={h.id} value={h.id} disabled={takenElsewhere}>{h.variantKey ? `${h.variantKey} · ` : ''}issued {format(new Date(h.issueDate), 'dd-MMM-yyyy')}</option>;
                              })}
                            </Select>
                            <Select value={st.replaceCondition} onChange={e => patch(ln.lineId, { replaceCondition: e.target.value as ReturnCondition })} className="w-32">
                              <option value="good">Good</option>
                              <option value="damaged">Damaged</option>
                              <option value="worn_out">Worn Out</option>
                              <option value="lost">Lost</option>
                            </Select>
                            {(st.replaceCondition === 'damaged' || st.replaceCondition === 'worn_out') && (
                              <label className="flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={st.receipt} onChange={e => patch(ln.lineId, { receipt: e.target.checked })} /> received</label>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    {item?.serialTracked && needed > 0 && state !== 'blocked' && (
                      <SerialPicker
                        ppeItemId={ln.ppeItemId}
                        candidates={serialCandidates}
                        value={st.serialIds}
                        onChange={ids => patch(ln.lineId, { serialIds: ids })}
                        required={needed}
                        label={`${item.itemCode} - one serial per unit`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {removed.size > 0 && (
            <button type="button" className="text-[11px] text-accent hover:underline cursor-pointer" onClick={() => setRemoved(new Set())}>Restore {removed.size} removed line(s)</button>
          )}
        </FormSection>

        <FormSection title="Dual Digital Signatures (Rule G7)" description="One pair of signatures covers every line of this issuance, including replaced items.">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <SignatureBox who="receiver" sig={receiverSignature} />
            <SignatureBox who="storeKeeper" sig={storeKeeperSignature} />
          </div>
        </FormSection>

        <div className="pt-4 flex justify-end gap-3 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => navigate('/issuances')}>Cancel</Button>
          <Button type="submit" disabled={kitIds.length === 0 || !receiverSignature || !storeKeeperSignature}>Issue</Button>
        </div>
      </form>

      <SignatureModal
        isOpen={!!activeSigner}
        title={activeSigner === 'receiver' ? 'Receiver Digital Signature' : 'Store Keeper Digital Signature'}
        onClose={() => setActiveSigner(null)}
        onSave={(dataUrl) => {
          if (activeSigner === 'receiver') setReceiverSignature(dataUrl);
          else setStoreKeeperSignature(dataUrl);
          setActiveSigner(null);
        }}
      />
    </div>
  );
}
