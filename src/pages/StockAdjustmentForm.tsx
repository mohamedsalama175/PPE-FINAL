import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { FormSection, FormGroup } from '../components/ui/FormSection';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Button } from '../components/ui/Button';
import { useToastStore } from '../store/toastStore';
import { StockAdjustment } from '../types';
import { AlertTriangle, Info, ShieldAlert, CheckCircle2 } from 'lucide-react';
import { SerialEntryBox } from '../components/serials/SerialEntryBox';
import { SerialPicker } from '../components/serials/SerialPicker';
import { useTranslation } from '../i18n/useTranslation';

export default function StockAdjustmentForm() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { ppeItems, locations, batches, stockBalances, currentUser, adjustStock, units, validateNewSerials } = usePPEStore();
  // PPE-057 / PPE-058: serials replace the quantity for a tracked item
  const [serialNumbers, setSerialNumbers] = React.useState<string[]>([]);
  const [serialIds, setSerialIds] = React.useState<string[]>([]);
  
  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocations = React.useMemo(() => {
    return isStoreKeeper 
      ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) 
      : locations;
  }, [isStoreKeeper, locations, currentUser.id]);

  const scrapLocations = React.useMemo(() => {
    return locations.filter(l => l.stockCondition === 'Scrap' || l.locationType === 'Scrap');
  }, [locations]);

  const addToast = useToastStore(s => s.addToast);

  const [type, setType] = React.useState<'IN' | 'OUT' | 'COUNT'>('IN');
  const [countedQty, setCountedQty] = React.useState<number | ''>('');
  
  const [formData, setFormData] = React.useState<Partial<StockAdjustment>>({
    type: 'IN',
    ppeItemId: '',
    locationId: myLocations.find(l => l.stockCondition !== 'Scrap')?.id || myLocations[0]?.id || '',
    variantKey: '',
    batchNumber: '',
    quantityDelta: 1,
    reasonCategory: '',
    reason: '',
    manufacturerExpiryDate: '',
    supplierDeliveryNote: '',
    destinationLocationId: ''
  });

  // When type changes, reset some fields
  React.useEffect(() => {
    setFormData(prev => ({
      ...prev,
      type,
      reasonCategory: '',
      batchNumber: '',
      variantKey: '',
      destinationLocationId: '',
      quantityDelta: 1
    }));
    setSerialNumbers([]);
    setSerialIds([]);
  }, [type]);

  const selectedItem = React.useMemo(() => {
    return ppeItems.find(p => p.id === formData.ppeItemId);
  }, [ppeItems, formData.ppeItemId]);

  const selectedLocation = React.useMemo(() => {
    return locations.find(l => l.id === formData.locationId);
  }, [locations, formData.locationId]);

  // Filter items linked to the selected location
  const availableItems = React.useMemo(() => {
    if (!formData.locationId) return [];
    return ppeItems.filter(p => p.active && !p.deletedAt && p.locationIds.includes(formData.locationId!));
  }, [ppeItems, formData.locationId]);

  // For Stock OUT: available batches
  const availableBatches = React.useMemo(() => {
    if (type !== 'OUT' || !formData.ppeItemId || !formData.locationId) return [];
    return batches.filter(b => b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId && b.availableQty > 0);
  }, [type, formData.ppeItemId, formData.locationId, batches]);

  const isDisposed = type === 'OUT' && formData.reasonCategory === 'Disposed';

  // For Stock IN: existing batches of this item at this location (if adding to existing)
  const existingBatchesAtLoc = React.useMemo(() => {
    if (type === 'OUT' || !formData.ppeItemId || !formData.locationId) return [];
    return batches.filter(b => b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId);
  }, [type, formData.ppeItemId, formData.locationId, batches]);

  // BD-I518: System quantity of the picked batch (available + quarantined), Counted and the difference
  const countBatch = type === 'COUNT' ? batches.find(b => b.batchNumber === formData.batchNumber && b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId) : undefined;
  const systemQty = countBatch ? countBatch.availableQty + (countBatch.quarantinedQty || 0) : 0;
  const countDiff = countedQty === '' || !countBatch ? 0 : Number(countedQty) - systemQty;

  // Capacity Warning for Stock IN (PPE-025)
  const isOverCapacity = React.useMemo(() => {
    if (type !== 'IN' || !selectedLocation || !selectedLocation.capacityUnits) return false;
    const currentOnHand = stockBalances
      .filter(b => b.locationId === selectedLocation.id)
      .reduce((sum, b) => sum + b.quantityOnHand, 0);
    return (currentOnHand + (Number(formData.quantityDelta) || 0)) > selectedLocation.capacityUnits;
  }, [type, selectedLocation, stockBalances, formData.quantityDelta]);

  // When picking a batch for OUT, auto fill batchNumber
  const handleBatchSelect = (batchId: string) => {
    const batch = batches.find(b => b.id === batchId);
    if (batch) {
      setFormData(prev => ({ 
        ...prev, 
        batchNumber: batch.batchNumber,
        variantKey: batch.variantKey || prev.variantKey
      }));
    }
  };

  const isCat3 = selectedItem?.riskCategory === 'III';
  const tracked = !!selectedItem?.serialTracked;
  const unitSymbol = units.find(u => u.id === selectedItem?.unitId)?.symbol || '';
  const qty = tracked ? (type === 'IN' ? serialNumbers.length : serialIds.length) : (Number(formData.quantityDelta) || 0);

  // reset serials when the item, location or batch changes
  React.useEffect(() => { setSerialNumbers([]); setSerialIds([]); }, [formData.ppeItemId, formData.locationId]);
  React.useEffect(() => { setSerialIds([]); }, [formData.batchNumber]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // BD-I518: a count always goes to approval, it never posts directly.
    if (type === 'COUNT') {
      if (!formData.ppeItemId || !formData.locationId || !formData.batchNumber || countedQty === '') { addToast('Pick the item, batch and enter the counted quantity.', 'error'); return; }
      if (countDiff === 0) { addToast('Counted equals System: nothing to adjust.', 'error'); return; }
      if ((formData.reason || '').trim().length < 10) { addToast('Reason detail must be at least 10 characters.', 'error'); return; }
      const reference = `ADJ-CNT-PPE-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;
      const res = adjustStock({
        ...formData, type: 'COUNT', reference, countedQty: Number(countedQty), quantityDelta: countDiff, status: 'pending', submittedBy: currentUser.id,
        ...(tracked ? (countDiff > 0 ? { serialNumbers } : { serialIds }) : {}),
      } as StockAdjustment);
      if (!res.success) { addToast(res.message || 'Could not submit the count.', 'error'); return; }
      addToast(`Count submitted for approval (${reference}). Stock changes only after it is approved.`, 'info');
      navigate('/stock/adjustments');
      return;
    }

    if (tracked) {
      if (type === 'IN') {
        const errs = validateNewSerials(formData.ppeItemId!, serialNumbers);
        if (serialNumbers.length === 0) { addToast(`${selectedItem!.itemCode} is serial tracked: enter one serial number per unit.`, 'error'); return; }
        if (errs.length > 0) { addToast(errs[0].message, 'error'); return; }
      } else if (serialIds.length === 0) {
        addToast('Pick the serial numbers leaving stock.', 'error');
        return;
      }
      if (type === 'OUT' && formData.reasonCategory === 'Quarantined') {
        addToast('Quarantine is not available for a serial-tracked item.', 'error');
        return;
      }
    }
    const quantityDelta = tracked ? qty : formData.quantityDelta;
    if (!formData.ppeItemId || !formData.locationId || !quantityDelta || (!formData.batchNumber && !isDisposed) || !formData.reasonCategory) {
      addToast('Please fill all required fields.', 'error');
      return;
    }

    if (quantityDelta <= 0) {
      addToast('Quantity must be greater than zero.', 'error');
      return;
    }

    if (formData.reasonCategory === 'Other' && (!formData.reason || formData.reason.length < 10)) {
      addToast('Reason detail must be at least 10 characters long when "Other" is selected.', 'error');
      return;
    }

    if (type === 'IN') {
      if (selectedLocation?.stockCondition === 'Scrap' || selectedLocation?.locationType === 'Scrap') {
        addToast('Scrap stock comes only from returns and Stock OUT (Rule G6 & PPE-025).', 'error');
        return;
      }
      if (formData.manufacturerExpiryDate) {
        const expDate = new Date(formData.manufacturerExpiryDate);
        if (expDate <= new Date()) {
          addToast('Manufacturer expiry date cannot be in the past (PPE-025).', 'error');
          return;
        }
      }
    }

    if (type === 'OUT' && !isDisposed) {
      const selectedBatch = batches.find(b => b.batchNumber === formData.batchNumber && b.ppeItemId === formData.ppeItemId && b.locationId === formData.locationId);
      if (!selectedBatch) {
         addToast('Invalid batch selected.', 'error');
         return;
      }
      if (quantityDelta > selectedBatch.availableQty) {
        addToast(`Quantity cannot exceed available stock (${selectedBatch.availableQty}).`, 'error');
        return;
      }
    }
    
    // Auto generate reference: ADJ-IN-YYYY-NNNNN or ADJ-OUT-YYYY-NNNNN
    const timestamp = Date.now().toString().slice(-5);
    const reference = `ADJ-${type}-${new Date().getFullYear()}-${timestamp}`;

    const delta = type === 'IN' ? quantityDelta : -quantityDelta;
    const status = isCat3 ? 'pending' : 'applied'; // Category III stock adjustments need approval (PPE-025, PPE-026)

    const res = adjustStock({
      ...formData,
      reference,
      quantityDelta: delta,
      status,
      submittedBy: currentUser.id,
      ...(tracked ? (type === 'IN' ? { serialNumbers } : { serialIds }) : {})
    } as StockAdjustment);
    if (!res.success) {
      addToast(res.message || 'Could not save the adjustment.', 'error');
      return; // keep the form as entered
    }
    
    if (status === 'pending') {
      addToast(`Category III stock adjustment submitted for HSE Supervisor approval (${reference}).`, 'info');
    } else {
      addToast(`Stock ${type} adjustment applied successfully (${reference}).`, 'success');
    }
    navigate('/stock/adjustments');
  };

  return (
    <div className="max-w-3xl space-y-6 pb-20">
      <PageHeader 
        title={type === 'IN' ? 'Record Stock IN (BD-I516)' : type === 'OUT' ? 'Record Stock OUT (BD-I517)' : 'Stock Count Adjustment (BD-I518)'}
        subtitle="Stock IN adds to an existing batch, Stock OUT removes by reason, a count corrects a batch after approval"
        onBack={() => navigate('/stock/adjustments')}
      />
      
      {/* Type Selector Tabs */}
      <div className="flex bg-surface border border-border rounded-lg p-1 w-fit shadow-sm">
        <button 
          type="button"
          className={`px-6 py-2 text-xs font-bold uppercase tracking-wider rounded-md transition-colors cursor-pointer ${
            type === 'IN' ? 'bg-canvas text-accent shadow-sm border border-border' : 'text-body hover:bg-canvas/50'
          }`}
          onClick={() => setType('IN')}
        >
          Stock IN (PPE-025)
        </button>
        <button 
          type="button"
          className={`px-6 py-2 text-xs font-bold uppercase tracking-wider rounded-md transition-colors cursor-pointer ${
            type === 'OUT' ? 'bg-canvas text-accent shadow-sm border border-border' : 'text-body hover:bg-canvas/50'
          }`}
          onClick={() => setType('OUT')}
        >
          Stock OUT (PPE-026)
        </button>
        <button
          type="button"
          className={`px-6 py-2 text-xs font-bold uppercase tracking-wider rounded-md transition-colors cursor-pointer ${
            type === 'COUNT' ? 'bg-canvas text-accent shadow-sm border border-border' : 'text-body hover:bg-canvas/50'
          }`}
          onClick={() => setType('COUNT')}
        >
          Stock Count
        </button>
      </div>

      {/* Category III Supervisor Approval Notice (PPE-025 & PPE-026) */}
      {isCat3 && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md flex items-center gap-2 text-amber-900 text-xs font-semibold">
          <ShieldAlert className="w-4 h-4 shrink-0 text-amber-700" />
          <span>Category III Item (Irreversible/Lethal): Stock adjustment will be queued for HSE Supervisor approval per Rule G14.</span>
        </div>
      )}

      {/* Capacity Warning Banner (PPE-025) */}
      {isOverCapacity && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md flex items-center gap-2 text-amber-900 text-xs font-semibold">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
          <span>Non-blocking capacity warning: Stock IN quantity will cause total stock to exceed the location capacity limit.</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="bg-surface border border-border rounded-lg p-6 space-y-6 shadow-sm">
        <FormSection title={type === 'IN' ? 'Receipt & Warehouse Parameters' : 'Deduction & Source Parameters'}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Location *">
              <Select 
                value={formData.locationId} 
                onChange={e => setFormData({...formData, locationId: e.target.value, ppeItemId: '', batchNumber: ''})} 
                required
              >
                <option value="">Select Location...</option>
                {myLocations.filter(l => type === 'OUT' || (l.stockCondition !== 'Scrap' && l.locationType !== 'Scrap')).map(l => (
                  <option key={l.id} value={l.id}>
                    {l.code} - {l.name} ({l.stockCondition})
                  </option>
                ))}
              </Select>
            </FormGroup>

            <FormGroup label="PPE Item *">
              <Select 
                value={formData.ppeItemId} 
                onChange={e => setFormData({...formData, ppeItemId: e.target.value, batchNumber: '', variantKey: ''})} 
                required
              >
                <option value="">Select Linked Item...</option>
                {availableItems.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.itemCode} - {p.name} (Cat {p.riskCategory})
                  </option>
                ))}
              </Select>
            </FormGroup>
          </div>

          {/* Variant Selection if item has variants */}
          {selectedItem?.variantAttributeValueIds && selectedItem.variantAttributeValueIds.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
              <FormGroup label="Variant / Attribute Value *">
                <Select
                  value={formData.variantKey || ''}
                  onChange={e => setFormData({...formData, variantKey: e.target.value})}
                  required
                >
                  <option value="">Select Variant...</option>
                  {selectedItem.variantAttributeValueIds.map(val => (
                    <option key={val} value={val}>{val}</option>
                  ))}
                </Select>
              </FormGroup>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            {type !== 'OUT' ? (
              <FormGroup label="Batch *">
                <Select value={formData.batchNumber || ''} onChange={e => setFormData({ ...formData, batchNumber: e.target.value })} required>
                  <option value="">Select an existing batch...</option>
                  {existingBatchesAtLoc.map(b => (
                    <option key={b.id} value={b.batchNumber}>
                      {b.batchNumber} · exp {String(b.expiryDate).slice(0, 7)} · qty {b.availableQty + (b.quarantinedQty || 0)}
                    </option>
                  ))}
                </Select>
                <p className="text-[11px] text-body mt-1">Only existing batches. A new batch comes from a Goods Receipt.</p>
                {formData.ppeItemId && formData.locationId && existingBatchesAtLoc.length === 0 && (
                  <p className="text-xs text-safety-red mt-1">No batch of this item at this location: record a Goods Receipt first.</p>
                )}
              </FormGroup>
            ) : isDisposed ? (
              <FormGroup label="Batch">
                <div className="input-base bg-canvas text-xs text-body">Not needed: stock leaves the Scrap location.</div>
              </FormGroup>
            ) : (
              <FormGroup label="Available Batch *">
                <Select 
                  value={availableBatches.find(b => b.batchNumber === formData.batchNumber)?.id || ''} 
                  onChange={e => handleBatchSelect(e.target.value)} 
                  required
                >
                  <option value="">Select Available Batch...</option>
                  {availableBatches.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.batchNumber} (Available: {b.availableQty})
                    </option>
                  ))}
                </Select>
                {formData.ppeItemId && formData.locationId && availableBatches.length === 0 && (
                  <p className="text-xs text-safety-red mt-1">No available batches for this item at this location.</p>
                )}
              </FormGroup>
            )}

            {type === 'COUNT' ? (
              <FormGroup label="Counted Quantity *">
                <Input type="number" min="0" value={countedQty} onChange={e => setCountedQty(e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0))} required />
              </FormGroup>
            ) : tracked ? (
              <FormGroup label={`${t('quantity')}`}>
                <div className="input-base bg-canvas font-semibold" aria-live="polite">{qty} {unitSymbol}</div>
                <p className="text-[11px] text-body mt-1">= {type === 'IN' ? t('serialsEntered') : t('serialsPicked')}</p>
              </FormGroup>
            ) : (
            <FormGroup label={type === 'IN' ? `Quantity to Add (${unitSymbol || '-'}) *` : `Quantity to Deduct (${unitSymbol || '-'}) *`}>
              <Input 
                type="number" 
                min="1" 
                value={formData.quantityDelta} 
                onChange={e => setFormData({...formData, quantityDelta: parseInt(e.target.value, 10) || 1})} 
                required 
              />
            </FormGroup>
            )}
          </div>

          {type === 'COUNT' && countBatch && (
            <div className="mt-4 grid grid-cols-3 gap-3 text-center text-xs">
              <div className="p-3 border border-border rounded bg-canvas"><div className="text-[10px] font-bold uppercase text-body">System</div><div className="text-lg font-bold text-ink">{systemQty}</div></div>
              <div className="p-3 border border-border rounded bg-canvas"><div className="text-[10px] font-bold uppercase text-body">Counted</div><div className="text-lg font-bold text-ink">{countedQty === '' ? '-' : countedQty}</div></div>
              <div className="p-3 border border-border rounded bg-canvas"><div className="text-[10px] font-bold uppercase text-body">Difference</div><div className={`text-lg font-bold ${countDiff < 0 ? 'text-safety-red' : countDiff > 0 ? 'text-safety-green' : 'text-body'}`}>{countDiff > 0 ? '+' : ''}{countDiff}</div></div>
            </div>
          )}
          {type === 'COUNT' && tracked && countDiff > 0 && (
            <div className="mt-4">
              <FormGroup label={`Add ${countDiff} serial number(s) *`} htmlFor="serial-entry">
                <SerialEntryBox id="serial-entry" ppeItemId={formData.ppeItemId!} value={serialNumbers} onChange={setSerialNumbers} />
              </FormGroup>
            </div>
          )}
          {type === 'COUNT' && tracked && countDiff < 0 && (
            <div className="mt-4">
              <SerialPicker ppeItemId={formData.ppeItemId!} locationId={formData.locationId} batchNumber={formData.batchNumber} value={serialIds} onChange={setSerialIds} required={-countDiff} label={`Pick ${-countDiff} serial number(s) to remove`} />
            </div>
          )}

          {/* PPE-057: serial entry on Stock IN / PPE-058: serial pick on Stock OUT */}
          {tracked && type === 'IN' && formData.ppeItemId && (
            <div className="mt-4">
              <FormGroup label={`${t('serialNumbers')} *`} htmlFor="serial-entry">
                <SerialEntryBox id="serial-entry" ppeItemId={formData.ppeItemId} value={serialNumbers} onChange={setSerialNumbers} />
              </FormGroup>
            </div>
          )}
          {tracked && type === 'OUT' && formData.ppeItemId && formData.batchNumber && (
            <div className="mt-4">
              <SerialPicker ppeItemId={formData.ppeItemId} locationId={formData.locationId} batchNumber={formData.batchNumber} value={serialIds} onChange={setSerialIds} />
            </div>
          )}

          {/* PPE-026: Destination Scrap Location when Damaged or Written Off */}
          {type === 'OUT' && (formData.reasonCategory === 'Damaged in Store' || formData.reasonCategory === 'Expired') && (
            <div className="mt-4 p-3 bg-canvas border border-border rounded text-xs text-body">
              The quantity moves to the Scrap location of this site and is marked Scrapped (Rule G6). If the site has no Scrap location, ask an Admin to set one up.
            </div>
          )}
          {type === 'OUT' && (formData.reasonCategory === 'Lost or Stolen' || formData.reasonCategory === 'Written Off') && (
            <div className="mt-4 p-3 bg-canvas border border-border rounded text-xs text-body">The item is gone: it leaves stock with no Scrap movement.</div>
          )}
          {type === 'OUT' && isDisposed && (
            <div className="mt-4 p-3 bg-canvas border border-border rounded text-xs text-body">Physical disposal: removes the quantity from this Scrap location for good.</div>
          )}
          {type === 'COUNT' && (
            <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 font-semibold">
              Every count goes to Pending Approval. The batch is set to the counted quantity only after it is approved. If stock moves meanwhile, a new count is needed.
            </div>
          )}

          {/* PPE-026: Quarantine Info Banner */}
          {type === 'OUT' && formData.reasonCategory === 'Quarantined' && (
            <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 font-semibold">
              <Info className="w-4 h-4 inline mr-1 text-amber-700" />
              Rule G9 Quarantine: Stock will not be removed from On Hand, but moved to Quarantined so Available drops by the specified quantity.
            </div>
          )}
        </FormSection>

        <FormSection title="Reason & Audit Documentation">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Reason Category *">
              <Select 
                value={formData.reasonCategory} 
                onChange={e => setFormData({...formData, reasonCategory: e.target.value})} 
                required
              >
                <option value="">Select Reason Category...</option>
                {type === 'IN' ? (
                  <>
                    <option value="Found in Store">Found in Store</option>
                    <option value="Supplier Top-up">Supplier Top-up</option>
                    <option value="Other">Other</option>
                  </>
                ) : type === 'COUNT' ? (
                  <option value="Stock Count">Stock Count</option>
                ) : (
                  <>
                    <option value="Damaged in Store">Damaged in Store</option>
                    <option value="Expired">Expired</option>
                    {!tracked && <option value="Quarantined">Quarantined</option>}
                    <option value="Lost or Stolen">Lost or Stolen</option>
                    <option value="Written Off">Written Off</option>
                    <option value="Disposed">Disposed (from a Scrap location)</option>
                    <option value="Other">Other</option>
                  </>
                )}
              </Select>
            </FormGroup>

            <FormGroup label="Reason Detail (Min 10 chars if 'Other') *">
              <Input 
                value={formData.reason} 
                onChange={e => setFormData({...formData, reason: e.target.value})} 
                placeholder="Audit explanation for this stock movement..." 
                required 
              />
            </FormGroup>
          </div>
        </FormSection>
        
        <div className="pt-4 flex justify-end gap-3 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => navigate('/stock/adjustments')}>Cancel</Button>
          <Button type="submit">{type === 'COUNT' ? 'Submit Count for Approval' : 'Submit Adjustment'}</Button>
        </div>
      </form>
    </div>
  );
}
