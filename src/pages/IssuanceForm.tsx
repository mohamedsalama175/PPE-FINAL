import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { FormSection, FormGroup } from '../components/ui/FormSection';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Button } from '../components/ui/Button';
import { SignatureModal } from '../components/ui/SignatureModal';
import { useToastStore } from '../store/toastStore';
import { addDays, addMonths, addYears, format } from 'date-fns';
import { ShieldCheck, AlertTriangle } from 'lucide-react';
import { SerialPicker } from '../components/serials/SerialPicker';

export default function IssuanceForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryEmployeeId = searchParams.get('employeeId');
  const queryItemId = searchParams.get('itemId');
  const queryReplacesIssuanceId = searchParams.get('replacesIssuanceId');

  const { ppeItems, locations, employees, issuances, currentUser, issueItem, batches, stockBalances, validateGenderMatch, units } = usePPEStore();
  // PPE-058: serials picked for a tracked item (quantity = serials picked)
  const [serialIds, setSerialIds] = React.useState<string[]>([]);

  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocations = React.useMemo(() => isStoreKeeper ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) : locations, [isStoreKeeper, locations, currentUser.id]);
  const addToast = useToastStore(s => s.addToast);

  const priorIssuance = React.useMemo(() => {
    return queryReplacesIssuanceId ? issuances.find(i => i.id === queryReplacesIssuanceId) : undefined;
  }, [queryReplacesIssuanceId, issuances]);

  const [formData, setFormData] = React.useState({
    employeeId: queryEmployeeId || employees[0]?.id || '',
    ppeItemId: queryItemId || ppeItems[0]?.id || '',
    locationId: myLocations[0]?.id || '',
    quantity: 1,
    batchNumber: '',
    variantKey: '',
    replacesIssuanceId: queryReplacesIssuanceId || '',
    storeKeeperSignature: '',
    receiverSignature: ''
  });

  const [issuanceError, setIssuanceError] = React.useState('');
  const [activeSigner, setActiveSigner] = React.useState<'receiver' | 'storeKeeper' | null>(null);

  // BD-I467 Replace: hand back one item the employee still holds while issuing the new one, one pair of signatures.
  const [replaceCondition, setReplaceCondition] = React.useState<'good' | 'damaged' | 'worn_out' | 'lost'>('good');
  const [replaceReceipt, setReplaceReceipt] = React.useState(true);
  const heldItems = React.useMemo(
    () => issuances.filter(i => i.employeeId === formData.employeeId && !i.isLoan && (i.status === 'issued' || i.status === 'partially_returned')),
    [issuances, formData.employeeId]
  );
  React.useEffect(() => {
    if (formData.replacesIssuanceId && !heldItems.some(h => h.id === formData.replacesIssuanceId)) {
      setFormData(prev => ({ ...prev, replacesIssuanceId: '' }));
    }
  }, [heldItems]);
  const replacedIssuance = heldItems.find(h => h.id === formData.replacesIssuanceId);
  const damagedOrWorn = replaceCondition === 'damaged' || replaceCondition === 'worn_out';

  const selectedItem = React.useMemo(() => ppeItems.find(p => p.id === formData.ppeItemId), [ppeItems, formData.ppeItemId]);
  const selectedEmployee = React.useMemo(() => employees.find(e => e.id === formData.employeeId), [employees, formData.employeeId]);

  // FIFO Batches recommendation (Rule G14)
  const availableBatches = React.useMemo(() => {
    if (!formData.ppeItemId || !formData.locationId) return [];
    return batches
      .filter(b => b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId && b.availableQty > 0 && b.status === 'Active')
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [formData.ppeItemId, formData.locationId, batches]);

  React.useEffect(() => {
    if (availableBatches.length > 0 && !formData.batchNumber) {
      setFormData(prev => ({ ...prev, batchNumber: availableBatches[0].batchNumber }));
    }
  }, [availableBatches]);

  const expectedReplacementDate = React.useMemo(() => {
    if (!selectedItem || !selectedItem.lifespanValue) return undefined;
    const now = new Date();
    if (selectedItem.lifespanType === 'Days') return format(addDays(now, selectedItem.lifespanValue), 'yyyy-MM-dd');
    if (selectedItem.lifespanType === 'Months') return format(addMonths(now, selectedItem.lifespanValue), 'yyyy-MM-dd');
    if (selectedItem.lifespanType === 'Years') return format(addYears(now, selectedItem.lifespanValue), 'yyyy-MM-dd');
    return undefined;
  }, [selectedItem]);

  const tracked = !!selectedItem?.serialTracked;
  const unitSymbol = units.find(u => u.id === selectedItem?.unitId)?.symbol || '';
  const quantity = tracked ? serialIds.length : formData.quantity;
  React.useEffect(() => { setSerialIds([]); }, [formData.ppeItemId, formData.locationId]);

  React.useEffect(() => {
    if (!selectedItem || !selectedItem.locationIds.includes(formData.locationId)) {
      setIssuanceError('Item is not configured as valid for the selected location.');
      return;
    }

    const bal = stockBalances.find(b => b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId);
    const availableOnHand = bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0;
    if (availableOnHand < quantity) {
      setIssuanceError(`Insufficient available stock (Available: ${availableOnHand} ${unitSymbol}, Requested: ${quantity} ${unitSymbol}).`);
      return;
    }

    // Rule G4: Gender Matching Validation
    if (formData.employeeId && formData.ppeItemId) {
      const genderCheck = validateGenderMatch(formData.employeeId, formData.ppeItemId, formData.variantKey);
      if (!genderCheck.valid) {
        setIssuanceError(genderCheck.reason || 'Gender mismatch violation (Rule G4).');
        return;
      }
    }

    setIssuanceError('');
  }, [formData.locationId, formData.ppeItemId, quantity, unitSymbol, formData.employeeId, formData.variantKey, selectedItem, stockBalances, validateGenderMatch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (issuanceError) {
      addToast(issuanceError, 'error');
      return;
    }
    if (tracked && serialIds.length === 0) {
      addToast('Pick or scan the serial numbers being issued.', 'error');
      return;
    }
    if (!formData.employeeId || !formData.ppeItemId || !formData.locationId || quantity <= 0) {
      addToast('Please fill all required fields correctly.', 'error');
      return;
    }
    if (!tracked && !formData.batchNumber) {
      addToast('A valid active batch must be selected (Rule G14 FIFO).', 'error');
      return;
    }
    if (!formData.storeKeeperSignature || !formData.receiverSignature) {
      addToast('Both digital signatures (Store Keeper & Receiver) are mandatory.', 'error');
      return;
    }
    if (replacedIssuance && damagedOrWorn && !replaceReceipt) {
      addToast('Confirm you physically received the old item (Damaged / Worn Out).', 'error');
      return;
    }

    const res = issueItem({
      employeeId: formData.employeeId,
      ppeItemId: formData.ppeItemId,
      locationId: formData.locationId,
      quantity,
      batchNumber: tracked ? undefined : formData.batchNumber,
      serialIds: tracked ? serialIds : undefined,
      variantKey: formData.variantKey,
      replace: replacedIssuance
        ? { issuanceId: replacedIssuance.id, condition: replaceCondition, physicalReceiptConfirmed: replaceCondition === 'lost' ? false : replaceReceipt }
        : undefined,
      issueDate: new Date().toISOString(),
      storeKeeperSignature: formData.storeKeeperSignature,
      receiverSignature: formData.receiverSignature,
      issuedBy: currentUser.id
    });

    if (!res.success) {
      addToast(res.message || 'Issue failed.', 'error');
      return;
    }
    if (res.success) {
      addToast(replacedIssuance ? 'Replacement issued. The old item was returned and linked to the new one (BD-I467).' : 'PPE successfully issued with digital audit signatures.', 'success');
      navigate('/issuances');
    }
  };

  return (
    <div className="max-w-3xl space-y-6 pb-20">
      <PageHeader
        title="Issue PPE (Single Item)"
        subtitle="Direct equipment assignment with FIFO batch selection, lifespan calculation, and dual signatures"
        onBack={() => navigate('/issuances')}
      />

      {priorIssuance && (
        <div className="p-3 bg-blue-50 border border-blue-200 text-blue-900 rounded text-xs font-semibold flex items-center justify-between">
          <span>Replacing Active Issuance: <strong>{priorIssuance.reference || priorIssuance.id}</strong>. Set the old item's condition below; return and issue are saved together with one pair of signatures.</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <FormSection title="Recipient & Location">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Employee">
              <Select value={formData.employeeId} onChange={e => setFormData({...formData, employeeId: e.target.value})}>
                {employees.filter(e => e.active).map(emp => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.employeeCode}) {emp.gender ? `· ${emp.gender}` : ''}
                  </option>
                ))}
              </Select>
            </FormGroup>

            <FormGroup label="Issuing Location">
              <Select value={formData.locationId} onChange={e => setFormData({...formData, locationId: e.target.value, batchNumber: ''})}>
                {myLocations.map(l => (
                  <option key={l.id} value={l.id}>{l.name} ({l.site})</option>
                ))}
              </Select>
            </FormGroup>
          </div>
        </FormSection>

        <FormSection title="Equipment Specifications">
          {issuanceError && (
            <div className="p-3 bg-red-50 border border-red-200 text-safety-red rounded text-xs font-semibold mb-4 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{issuanceError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="PPE Item">
              <Select value={formData.ppeItemId} onChange={e => setFormData({...formData, ppeItemId: e.target.value, batchNumber: ''})}>
                {ppeItems.filter(p => p.active && !p.deletedAt).map(p => (
                  <option key={p.id} value={p.id}>{p.name} ({p.itemCode})</option>
                ))}
              </Select>
            </FormGroup>

            {selectedItem?.hasSize && (
              <FormGroup label="Size / Variant Selection">
                <Select value={formData.variantKey} onChange={e => setFormData({...formData, variantKey: e.target.value})} required>
                  <option value="">Select Size / Variant...</option>
                  {selectedItem.variantAttributeValueIds.map(val => (
                    <option key={val} value={val}>{val}</option>
                  ))}
                </Select>
              </FormGroup>
            )}
          </div>

          {tracked ? (
            <div className="mt-4 space-y-2">
              <SerialPicker ppeItemId={formData.ppeItemId} locationId={formData.locationId} value={serialIds} onChange={setSerialIds} />
              <p className="text-xs text-body">Quantity: <strong className="text-ink">{serialIds.length} {unitSymbol}</strong> (= serials picked)</p>
            </div>
          ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <FormGroup label="FIFO Recommended Batch (G14)">
              <Select value={formData.batchNumber} onChange={e => setFormData({...formData, batchNumber: e.target.value})}>
                <option value="">Select Batch...</option>
                {availableBatches.map(b => (
                  <option key={b.id} value={b.batchNumber}>
                    {b.batchNumber} (Avail: {b.availableQty}) &middot; Exp: {format(new Date(b.expiryDate), 'yyyy-MM')}
                  </option>
                ))}
              </Select>
            </FormGroup>

            <FormGroup label={`Quantity (${unitSymbol || '-'})`}>
              <Input
                type="number"
                min="1"
                value={formData.quantity}
                onChange={e => setFormData({...formData, quantity: parseInt(e.target.value, 10) || 1})}
              />
            </FormGroup>
          </div>
          )}

          {expectedReplacementDate && (
            <div className="mt-4 p-3 bg-canvas border border-border rounded flex items-center justify-between text-xs">
              <span className="font-semibold text-body">Auto-Calculated Lifespan Replacement Due Date (Rule G5):</span>
              <span className="font-bold text-accent font-mono text-sm">{expectedReplacementDate}</span>
            </div>
          )}
        </FormSection>

        {/* BD-I467 Replace: shows the employee's current items */}
        <FormSection title="Replace an Item the Employee Holds (optional)" description="Pick the old item and its condition. It is returned by the same rules as a return (Good to Used as Reused, Damaged / Worn Out scrapped, Lost closed with no stock movement). If the new item is out of stock nothing changes.">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Replaces (old item)">
              <Select value={formData.replacesIssuanceId} onChange={e => setFormData({ ...formData, replacesIssuanceId: e.target.value })}>
                <option value="">No replacement: plain issue</option>
                {heldItems.map(h => {
                  const p = ppeItems.find(x => x.id === h.ppeItemId);
                  return (
                    <option key={h.id} value={h.id}>
                      {(p?.name || h.ppeItemId)} · {h.quantity} · issued {format(new Date(h.issueDate), 'dd-MMM-yyyy')} · {h.reference || h.id}
                    </option>
                  );
                })}
              </Select>
            </FormGroup>
            {replacedIssuance && (
              <FormGroup label="Old item condition *">
                <Select value={replaceCondition} onChange={e => setReplaceCondition(e.target.value as typeof replaceCondition)}>
                  <option value="good">Good (to Used, Reused)</option>
                  <option value="damaged">Damaged (scrapped)</option>
                  <option value="worn_out">Worn Out (scrapped)</option>
                  <option value="lost">Lost (closed, no stock movement)</option>
                </Select>
              </FormGroup>
            )}
          </div>
          {replacedIssuance && damagedOrWorn && (
            <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
              <input type="checkbox" checked={replaceReceipt} onChange={e => setReplaceReceipt(e.target.checked)} className="rounded border-border w-4 h-4" />
              I physically received the old item back *
            </label>
          )}
          {heldItems.length === 0 && <p className="mt-2 text-[11px] text-body">This employee holds no active items.</p>}
        </FormSection>

        {/* Digital Signatures Pad */}
        <FormSection title="Dual Digital Signatures" description={replacedIssuance ? 'One pair of signatures covers the return and the issue.' : 'Capture digital signatures for the Store Keeper and the recipient Employee.'}>
          <div className="grid grid-cols-2 gap-6">
            {/* Receiver Signature */}
            <div className="border border-border rounded-lg p-4 flex flex-col items-center justify-center min-h-[140px] bg-canvas">
              <div className="text-xs font-bold uppercase tracking-wider text-body mb-3">Receiver Signature</div>
              {formData.receiverSignature ? (
                <div className="flex flex-col items-center">
                  <img src={formData.receiverSignature} alt="Receiver" className="h-14 max-w-[180px] border border-border rounded bg-white shadow-sm mb-2" />
                  <button
                    type="button"
                    onClick={() => setActiveSigner('receiver')}
                    className="text-[11px] text-accent hover:underline cursor-pointer"
                  >
                    Redraw Signature
                  </button>
                </div>
              ) : (
                <Button type="button" variant="secondary" size="sm" onClick={() => setActiveSigner('receiver')}>
                  Tap to Sign (Receiver)
                </Button>
              )}
            </div>

            {/* Store Keeper Signature */}
            <div className="border border-border rounded-lg p-4 flex flex-col items-center justify-center min-h-[140px] bg-canvas">
              <div className="text-xs font-bold uppercase tracking-wider text-body mb-3">Store Keeper Signature</div>
              {formData.storeKeeperSignature ? (
                <div className="flex flex-col items-center">
                  <img src={formData.storeKeeperSignature} alt="Store Keeper" className="h-14 max-w-[180px] border border-border rounded bg-white shadow-sm mb-2" />
                  <button
                    type="button"
                    onClick={() => setActiveSigner('storeKeeper')}
                    className="text-[11px] text-accent hover:underline cursor-pointer"
                  >
                    Redraw Signature
                  </button>
                </div>
              ) : (
                <Button type="button" variant="secondary" size="sm" onClick={() => setActiveSigner('storeKeeper')}>
                  Tap to Sign (Store Keeper)
                </Button>
              )}
            </div>
          </div>
        </FormSection>

        <div className="pt-4 flex justify-end gap-3 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => navigate('/issuances')}>
            Cancel
          </Button>
          <Button type="submit" disabled={!!issuanceError || !formData.receiverSignature || !formData.storeKeeperSignature}>
            Complete Issuance
          </Button>
        </div>
      </form>

      {/* Signature Capture Modal */}
      <SignatureModal
        isOpen={!!activeSigner}
        title={activeSigner === 'receiver' ? 'Receiver Digital Signature' : 'Store Keeper Digital Signature'}
        onClose={() => setActiveSigner(null)}
        onSave={(dataUrl) => {
          if (activeSigner === 'receiver') setFormData(prev => ({ ...prev, receiverSignature: dataUrl }));
          else setFormData(prev => ({ ...prev, storeKeeperSignature: dataUrl }));
          setActiveSigner(null);
        }}
      />
    </div>
  );
}
