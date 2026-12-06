import * as React from 'react';
import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useStore, locationObStatus, receiptVariantKey } from '../store/useStore';
import { generateId } from '../lib/utils';
import { PageHeader } from '../components/layout/PageHeader';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { StatusBadge } from '../components/ui/StatusBadge';
import { Trash2, Plus, Info, Upload, Download, AlertTriangle, CheckCircle2, Lock } from 'lucide-react';
import { OpeningBalance, OpeningBalanceLine, ReceiptType } from '../types';
import { buildReceiptTemplate, parseReceiptSheet, buildErrorSheet, downloadBuffer, SheetRowError } from '../lib/receiptSheet';
import { SerialEntryBox } from '../components/serials/SerialEntryBox';
import { normalizeSerial } from '../lib/serials';
import { useToastStore } from '../store/toastStore';

export default function OpeningBalanceForm() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const { 
    currentUser, 
    locations, 
    ppeItems,
    openingBalances, 
    saveOpeningBalance, 
    approveOpeningBalance, 
    rejectOpeningBalance,
    cancelOpeningBalance,
    cloneOpeningBalance,
    stockBalances,
    batches,
    units,
    validateNewSerials
  } = useStore();

  const addToast = useToastStore(s => s.addToast);
  const isNew = !id;
  const existingDoc = openingBalances.find(ob => ob.id === id);

  // BD-I515: one screen records both. ?type=goods-receipt opens it as a Goods Receipt.
  const initialType: ReceiptType = searchParams.get('type') === 'goods-receipt' ? 'Goods Receipt' : 'Opening Balance';
  const refFor = (t: ReceiptType) => `ADJ-${t === 'Goods Receipt' ? 'GR' : 'OB'}-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}`;
  const [formData, setFormData] = useState<Partial<OpeningBalance>>({
    receiptType: initialType,
    supplier: '',
    deliveryNote: '',
    reference: refFor(initialType),
    locationId: '',
    referenceDate: new Date().toISOString().split('T')[0],
    notes: '',
    lines: [],
    status: 'Draft'
  });

  const [lines, setLines] = useState<Partial<OpeningBalanceLine>[]>([]);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (existingDoc) {
      setFormData(existingDoc);
      setLines(existingDoc.lines);
    }
  }, [existingDoc]);

  // Derived state
  const isReadOnly = formData.status === 'Approved' || formData.status === 'Pending Approval';
  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const isManager = currentUser.role === 'HSE Supervisor' || currentUser.role === 'Admin';

  // Filter locations: Active, non-scrap, assigned if Store Keeper
  const validLocations = useMemo(() => {
    return locations.filter(l => {
      if (!l.active || l.deletedAt) return false;
      if (l.stockCondition === 'Scrap' || l.locationType === 'Scrap') return false; // Rule G6 & PPE-024
      if (isStoreKeeper && !l.assignedStoreKeeperIds.includes(currentUser.id)) return false;
      // An Opening Balance is offered only for locations with status Open (a Goods Receipt: any location)
      if (formData.receiptType !== 'Goods Receipt' && l.id !== formData.locationId && locationObStatus({ openingBalances, locations }, l.id, formData.id) !== 'Open') return false;
      return true;
    });
  }, [locations, isStoreKeeper, currentUser.id, formData.receiptType, formData.locationId, formData.id, openingBalances]);

  const selectedLocation = useMemo(() => {
    return locations.find(l => l.id === formData.locationId);
  }, [locations, formData.locationId]);

  const isGR = formData.receiptType === 'Goods Receipt';

  // BD-I515: one Opening Balance per location. Done or In Progress (by another document) blocks it. A Goods Receipt is never blocked.
  const obStatus = useMemo(
    () => (formData.locationId ? locationObStatus({ openingBalances, locations }, formData.locationId, formData.id) : 'Open'),
    [formData.locationId, formData.id, openingBalances, locations]
  );
  const isLocationClosed = !isGR && obStatus !== 'Open' && (isNew || formData.status === 'Draft');
  const locationHasApprovedBalance = false;
  const isFinal = formData.status === 'Approved' || formData.status === 'Rejected' || formData.status === 'Cancelled';

  const store = useStore.getState;
  const groupAttrs = (itemId?: string) => {
    const st = store();
    const item = st.ppeItems.find(p => p.id === itemId);
    const group = st.itemGroups.find(g => g.id === item?.itemGroupId);
    return (group?.attributeIds || []).map(aid => st.attributes.find(a => a.id === aid)).filter(Boolean) as ReturnType<typeof store>['attributes'];
  };

  // Capacity calculation
  const totalQuantity = useMemo(() => {
    return lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
  }, [lines]);

  const currentOnHand = useMemo(() => {
    if (!formData.locationId) return 0;
    return stockBalances
      .filter(b => b.locationId === formData.locationId)
      .reduce((sum, b) => sum + b.quantityOnHand, 0);
  }, [stockBalances, formData.locationId]);

  const projectedOnHand = currentOnHand + totalQuantity;
  const locationCapacity = selectedLocation?.capacityUnits || 0;
  const isOverCapacity = locationCapacity > 0 && projectedOnHand > locationCapacity;

  const validateForm = () => {
    const newErrors: Record<string, string> = {};
    if (!formData.locationId) newErrors.locationId = 'Location is required';
    if (!formData.referenceDate) newErrors.referenceDate = 'Reference date is required';
    if (isLocationClosed) newErrors.locationId = 'Opening balance is closed for this location. Use a stock adjustment.';
    if (locationHasApprovedBalance) newErrors.locationId = 'An approved opening balance already exists for this location.';
    if (lines.length === 0) newErrors.lines = 'At least one line item is required';

    const seenBatches = new Set<string>();
    lines.forEach((line, idx) => {
      if (!line.ppeItemId) newErrors[`line-${idx}-ppe`] = 'Item required';
      if (!line.batchNumber) newErrors[`line-${idx}-batch`] = 'Batch required';
      if (!line.expiryDate) newErrors[`line-${idx}-expiry`] = 'Expiry required';
      for (const a of groupAttrs(line.ppeItemId)) {
        if (!line.attributes?.[a.id]) newErrors[`line-${idx}-attr-${a.id}`] = `Choose ${a.name}`;
      }
      // BD-I515: only new batches here. An existing batch is added to with Stock IN.
      if (line.ppeItemId && line.batchNumber && formData.locationId && batches.some(b => b.batchNumber === line.batchNumber && b.ppeItemId === line.ppeItemId && b.locationId === formData.locationId)) {
        newErrors[`line-${idx}-batch`] = 'This batch already exists at the location: use Stock IN';
      }
      const lineItem = ppeItems.find(p => p.id === line.ppeItemId);
      if (lineItem?.serialTracked) {
        // PPE-057: one serial per unit, quantity = serials entered
        const serials = line.serialNumbers || [];
        const others = lines.filter((_, j) => j !== idx && lines[j].ppeItemId === line.ppeItemId).flatMap(l => l.serialNumbers || []);
        const errs = validateNewSerials(lineItem.id, serials);
        const repeated = serials.find(sn => others.includes(sn));
        if (serials.length === 0) newErrors[`line-${idx}-qty`] = 'Enter one serial number per unit';
        else if (errs.length > 0) newErrors[`line-${idx}-qty`] = errs[0].message;
        else if (repeated) newErrors[`line-${idx}-qty`] = `${repeated} is already on another line`;
      } else if (!line.quantity || line.quantity <= 0) newErrors[`line-${idx}-qty`] = 'Quantity must be > 0';

      const key = `${line.ppeItemId}-${line.variantKey || ''}-${line.batchNumber}`;
      if (seenBatches.has(key)) {
        newErrors[`line-${idx}-batch`] = 'Duplicate batch for same item and variant on this document';
      }
      if (line.ppeItemId && line.batchNumber) {
        seenBatches.add(key);
      }
    });

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSaveDraft = () => {
    if (!formData.locationId || !formData.referenceDate) {
      addToast('Location and Reference Date are required to save draft.', 'error');
      return;
    }
    if (isLocationClosed) {
      addToast('Opening balance is closed for this location. Use a stock adjustment.', 'error');
      return;
    }

    const doc: OpeningBalance = {
      id: isNew ? generateId() : formData.id!,
      receiptType: formData.receiptType || 'Opening Balance',
      supplier: formData.supplier,
      deliveryNote: formData.deliveryNote,
      reference: formData.reference || refFor(formData.receiptType || 'Opening Balance'),
      locationId: formData.locationId,
      referenceDate: formData.referenceDate,
      notes: formData.notes,
      status: 'Draft',
      clonedFromId: formData.clonedFromId,
      preparedBy: formData.preparedBy || currentUser.id,
      lines: lines as OpeningBalanceLine[],
      createdAt: formData.createdAt || new Date().toISOString()
    };
    const res = saveOpeningBalance(doc);
    if (!res.success) { addToast(res.message || 'Could not save.', 'error'); return; }
    addToast(` saved as Draft.`, 'success');
    navigate('/stock/opening-balances');
  };

  const handleSubmitApproval = () => {
    if (!validateForm()) return;

    // An expiry before the receipt date is a warning the user confirms (BD-I515, BD-I520).
    const past = lines.filter(l => l.expiryDate && formData.referenceDate && new Date(l.expiryDate) < new Date(formData.referenceDate));
    let pastConfirmed = !!formData.pastExpiryConfirmed;
    if (past.length > 0 && !pastConfirmed) {
      if (!window.confirm(`Warning: ${past.length} line(s) expire before the receipt date. Submit anyway?`)) return;
      pastConfirmed = true;
    }

    const doc: OpeningBalance = {
      id: isNew ? generateId() : formData.id!,
      receiptType: formData.receiptType || 'Opening Balance',
      supplier: formData.supplier,
      deliveryNote: formData.deliveryNote,
      reference: formData.reference || refFor(formData.receiptType || 'Opening Balance'),
      locationId: formData.locationId!,
      referenceDate: formData.referenceDate!,
      notes: formData.notes,
      status: 'Pending Approval',
      pastExpiryConfirmed: pastConfirmed,
      clonedFromId: formData.clonedFromId,
      preparedBy: formData.preparedBy || currentUser.id,
      lines: lines as OpeningBalanceLine[],
      createdAt: formData.createdAt || new Date().toISOString(),
      submittedAt: new Date().toISOString()
    };
    const res = saveOpeningBalance(doc);
    if (!res.success) { addToast(res.message || 'Could not submit.', 'error'); return; }
    addToast(isGR ? 'Goods Receipt submitted for approval. Nothing posts until it is approved.' : 'Opening balance submitted for approval.', 'success');
    navigate('/stock/opening-balances');
  };

  const handleApprove = () => {
    if (formData.id) {
      const res = approveOpeningBalance(formData.id, currentUser.id);
      if (res && !res.success) {
        addToast(res.message || 'Error approving opening balance.', 'error');
        return;
      }
      addToast(isGR ? 'Goods Receipt approved. New batches created and stock increased.' : 'Opening balance approved. The location status is now Done.', 'success');
      navigate('/stock/opening-balances');
    }
  };

  const handleReject = () => {
    if (rejectReason.length < 20) {
      addToast('Rejection reason must be at least 20 characters.', 'error');
      return;
    }
    if (formData.id) {
      rejectOpeningBalance(formData.id, rejectReason);
      setShowRejectModal(false);
      addToast('Opening balance rejected.', 'info');
      navigate('/stock/opening-balances');
    }
  };

  const addLine = () => {
    setLines([...lines, { 
      id: generateId(), 
      ppeItemId: '', 
      attributes: {},
      batchNumber: `BATCH-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`, 
      quantity: 1, 
      costPerUnit: 0, 
      expiryDate: '' 
    }]);
  };

  const updateLine = (index: number, field: keyof OpeningBalanceLine, value: any) => {
    const newLines = [...lines];
    newLines[index] = { ...newLines[index], [field]: value };
    if (field === 'ppeItemId') { newLines[index].serialNumbers = undefined; newLines[index].attributes = {}; newLines[index].variantKey = undefined; } // a new item starts new attributes and serials
    if (field === 'attributes') newLines[index].variantKey = receiptVariantKey(store(), newLines[index] as any) || undefined;
    if (field === 'serialNumbers') newLines[index].quantity = (value as string[]).length;
    setLines(newLines);
  };

  const removeLine = (index: number) => {
    setLines(lines.filter((_, i) => i !== index));
  };

  // BD-I521: Excel template (attribute columns + dropdowns + Reference sheet) and upload with row checks
  const [sheetHeadersState, setSheetHeadersState] = useState<string[]>([]);
  const [sheetErrors, setSheetErrors] = useState<SheetRowError[]>([]);

  const handleDownloadTemplate = async () => {
    if (!formData.locationId) { addToast('Choose the location first: the template lists its items.', 'error'); return; }
    const buf = await buildReceiptTemplate(useStore.getState(), formData.locationId);
    downloadBuffer(buf, `${isGR ? 'goods_receipt' : 'opening_balance'}_template.xlsx`);
    addToast('Template downloaded. It has one column per attribute and a Reference sheet.', 'success');
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!formData.locationId) { addToast('Choose the location before uploading.', 'error'); return; }
    const res = await parseReceiptSheet(await file.arrayBuffer(), useStore.getState(), {
      locationId: formData.locationId, referenceDate: formData.referenceDate || '', pastExpiryConfirmed: formData.pastExpiryConfirmed,
    }, lines as OpeningBalanceLine[]);
    if (res.fatal) { addToast(res.fatal, 'error'); return; }
    setLines(prev => [...prev, ...res.lines]); // the document stays a Draft
    setSheetErrors(res.errors);
    setSheetHeadersState(res.headers);
    addToast(res.errors.length
      ? `Loaded ${res.lines.length} line(s). ${res.errors.length} row(s) were rejected: see the list.`
      : `Loaded ${res.lines.length} line(s) from the sheet.`, res.errors.length ? 'info' : 'success');
  };

  const handleDownloadErrorReport = async () => {
    if (sheetErrors.length === 0) return;
    downloadBuffer(await buildErrorSheet(sheetHeadersState, sheetErrors), `${isGR ? 'goods_receipt' : 'opening_balance'}_errors.xlsx`);
  };
  let statusVariant: any = 'neutral';
  if (formData.status === 'Approved') statusVariant = 'success';
  if (formData.status === 'Pending Approval') statusVariant = 'warning';
  if (formData.status === 'Rejected') statusVariant = 'error';

  return (
    <div className="space-y-6 pb-20 max-w-5xl">
      <PageHeader 
        title={isNew ? (isGR ? 'Record a Goods Receipt (BD-I515)' : 'Post Opening Balance for Location (PPE-024)') : `${isGR ? 'Goods Receipt' : 'Opening Balance'}: ${formData.reference || formData.id}`}
        subtitle={isGR ? 'New batches from a delivery. Supplier and delivery note are optional. Nothing posts until it is approved.' : 'Initialize physical inventory count per warehouse before transactions commence'}
        onBack={() => navigate('/stock/opening-balances')}
        actions={
          <div className="flex space-x-3 items-center">
            {!isNew && existingDoc && (
              <Button variant="secondary" size="sm" onClick={() => {
                const r = cloneOpeningBalance(existingDoc.id, currentUser.id);
                if (!r.success) { addToast(r.message || 'Could not clone.', 'error'); return; }
                addToast('Cloned into a new Draft.', 'success');
                navigate(`/stock/opening-balances/${r.id}`);
              }}>Clone</Button>
            )}

            {formData.status === 'Draft' && !isNew && (
              <Button variant="secondary" size="sm" onClick={() => {
                if (!window.confirm('Cancel this Draft? It cannot be changed afterwards (you can clone it).')) return;
                const r = cancelOpeningBalance(formData.id!, currentUser.id);
                if (!r.success) { addToast(r.message || 'Could not cancel.', 'error'); return; }
                addToast('Draft cancelled.', 'info');
                navigate('/stock/opening-balances');
              }}>Cancel Draft</Button>
            )}

            {(formData.status === 'Draft' || isNew) && (
              <>
                <Button variant="secondary" onClick={handleSaveDraft} disabled={isLocationClosed}>
                  Save Draft
                </Button>
                <Button onClick={handleSubmitApproval} disabled={isLocationClosed || lines.length === 0}>
                  Submit for Approval
                </Button>
              </>
            )}
                        {formData.status === 'Pending Approval' && isManager && (
              <>
                <Button variant="destructive" onClick={() => setShowRejectModal(true)}>Reject</Button>
                <Button onClick={handleApprove}>Approve & Create Batches</Button>
              </>
            )}

            {formData.status === 'Approved' && (
              <Button variant="secondary" onClick={() => window.print()}>Print Document</Button>
            )}
          </div>
        }
      />

      {/* Closed Location Hard Block Banner (PPE-024) */}
      {isLocationClosed && (
        <div className="p-4 rounded-md bg-red-50 border border-red-200 flex items-start space-x-3 text-safety-red">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold text-sm">Opening Balance is Closed for this Location</div>
            <p className="text-xs mt-0.5">Opening balance is closed for this location. Use a stock adjustment (PPE-024).</p>
          </div>
        </div>
      )}

      {/* Reused Stock Condition Notice (PPE-024) */}
      {selectedLocation?.stockCondition === 'Used' && (
        <div className="p-3 rounded-md bg-amber-50 border border-amber-200 flex items-center space-x-2 text-amber-900 text-xs font-semibold">
          <Info className="w-4 h-4 shrink-0 text-amber-700" />
          <span>Used Location: Stock physically present here will be initialized as <strong>Reused</strong> equipment (Rule G6 & PPE-024).</span>
        </div>
      )}

      {/* Capacity Warning Banner (PPE-024) */}
      {isOverCapacity && (
        <div className="p-3 rounded-md bg-amber-50 border border-amber-200 flex items-center space-x-2 text-amber-900 text-xs font-semibold">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
          <span>Non-blocking capacity warning: Total quantity ({projectedOnHand} units) will exceed warehouse storage capacity ({locationCapacity} units).</span>
        </div>
      )}

      {formData.status && !isNew && (
        <div className={`p-4 rounded-md border flex items-center justify-between ${
          formData.status === 'Approved' ? 'bg-green-50 border-green-200' :
          formData.status === 'Rejected' ? 'bg-red-50 border-red-200' :
          formData.status === 'Pending Approval' ? 'bg-amber-50 border-amber-200' :
          'bg-gray-50 border-gray-200'
        }`}>
           <div className="flex items-center space-x-3">
             <StatusBadge status={statusVariant} label={formData.status} />
             <span className="text-xs text-body font-mono">
               Ref: {formData.reference} &middot; 
               {formData.status === 'Approved' && formData.approvedAt && ` Approved on ${new Date(formData.approvedAt).toLocaleString()}`}
               {formData.status === 'Rejected' && formData.rejectionReason && ` Rejected: ${formData.rejectionReason}`}
               {formData.status === 'Pending Approval' && ` Submitted on ${new Date(formData.submittedAt || '').toLocaleString()}`}
             </span>
           </div>
        </div>
      )}

      {/* Header Info */}
      <div className="bg-surface border border-border rounded-lg shadow-sm p-6 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Receipt Type *</label>
            <Select
              value={formData.receiptType || 'Opening Balance'}
              onChange={(e) => {
                const t = e.target.value as ReceiptType;
                setFormData({ ...formData, receiptType: t, reference: refFor(t) });
              }}
              disabled={isReadOnly || !isNew}
            >
              <option value="Opening Balance">Opening Balance (go-live count)</option>
              <option value="Goods Receipt">Goods Receipt (new delivery)</option>
            </Select>
          </div>

          {isGR && (
            <>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Supplier (optional)</label>
                <Input
                  value={formData.supplier || ''}
                  onChange={(e) => setFormData({ ...formData, supplier: e.target.value })}
                  disabled={isReadOnly}
                  placeholder="ABC Safety"
                  className={errors.supplier ? 'border-red-500' : ''}
                />
                {errors.supplier && <p className="text-xs text-red-500 mt-1">{errors.supplier}</p>}
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Delivery Note (optional)</label>
                <Input
                  value={formData.deliveryNote || ''}
                  onChange={(e) => setFormData({ ...formData, deliveryNote: e.target.value })}
                  disabled={isReadOnly}
                  placeholder="DN-4471"
                  className={errors.deliveryNote ? 'border-red-500 font-mono' : 'font-mono'}
                />
                {errors.deliveryNote && <p className="text-xs text-red-500 mt-1">{errors.deliveryNote}</p>}
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Location *</label>
            <Select
              value={formData.locationId}
              onChange={(e) => setFormData({ ...formData, locationId: e.target.value })}
              disabled={isReadOnly}
              className={errors.locationId ? 'border-red-500' : ''}
            >
              <option value="">Select Location...</option>
              {validLocations.map(loc => (
                <option key={loc.id} value={loc.id}>
                  {loc.code} - {loc.name} ({loc.stockCondition})
                </option>
              ))}
            </Select>
            {errors.locationId && <p className="text-xs text-red-500 mt-1">{errors.locationId}</p>}
          </div>
          
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Reference Date *</label>
            <Input
              type="date"
              value={formData.referenceDate}
              max={new Date().toISOString().split('T')[0]}
              onChange={(e) => setFormData({ ...formData, referenceDate: e.target.value })}
              disabled={isReadOnly}
              className={errors.referenceDate ? 'border-red-500' : ''}
            />
            {errors.referenceDate && <p className="text-xs text-red-500 mt-1">{errors.referenceDate}</p>}
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">System Reference</label>
            <Input
              value={formData.reference || ''}
              disabled
              className="bg-canvas font-mono text-xs"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs font-bold uppercase tracking-wider text-body mb-1">Count Notes & Verification Details</label>
            <textarea
              className="input-base min-h-[60px] text-xs"
              maxLength={500}
              value={formData.notes || ''}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              disabled={isReadOnly}
              placeholder="e.g. Physical count conducted on site during go-live transition..."
            />
          </div>
        </div>
      </div>

      {/* Line Items Section with Spreadsheet Import (PPE-024) */}
      <div className="bg-surface border border-border rounded-lg shadow-sm">
        <div className="px-6 py-4 border-b border-border flex flex-wrap justify-between items-center gap-3 bg-canvas">
          <div>
            <h3 className="text-sm font-bold text-ink uppercase tracking-wider">Inventory Lines ({lines.length})</h3>
            <p className="text-xs text-body mt-0.5">Total Quantity: <strong>{totalQuantity} units</strong> &middot; Warehouse Space: {projectedOnHand} / {locationCapacity || '∞'}</p>
          </div>
          {!isReadOnly && !isLocationClosed && (
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={handleDownloadTemplate}>
                <Download className="w-3.5 h-3.5 mr-1" /> Download Template
              </Button>
              <label className="cursor-pointer">
                <input type="file" accept=".xlsx" onChange={handleFileUpload} className="hidden" />
                <span className="inline-flex items-center justify-center px-3 py-1.5 text-xs font-semibold rounded bg-canvas border border-border hover:bg-surface text-ink shadow-sm">
                  <Upload className="w-3.5 h-3.5 mr-1" /> Upload Sheet
                </span>
              </label>
              <Button size="sm" onClick={addLine}>
                <Plus className="w-3.5 h-3.5 mr-1" /> Add Line
              </Button>
            </div>
          )}
        </div>
        
        {sheetErrors.length > 0 && (
          <div className="border-b border-amber-200 bg-amber-50 text-xs text-amber-900">
            <div className="p-3 flex justify-between items-center">
              <span>{sheetErrors.length} row(s) of the sheet were rejected and not added.</span>
              <Button size="sm" variant="secondary" onClick={handleDownloadErrorReport}>
                <Download className="w-3 h-3 mr-1" /> Download Error Sheet
              </Button>
            </div>
            <ul className="px-4 pb-3 max-h-32 overflow-auto font-mono text-[11px]">
              {sheetErrors.slice(0, 50).map(e => <li key={e.row}>Row {e.row}: {e.reason}</li>)}
            </ul>
          </div>
        )}

        {errors.lines && <div className="p-4 text-xs font-semibold text-safety-red bg-red-50 border-b border-red-100">{errors.lines}</div>}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-canvas border-b border-border text-body uppercase font-bold">
              <tr>
                <th className="px-4 py-3">PPE Catalog Item *</th>
                <th className="px-4 py-3 w-48">Attributes *</th>
                <th className="px-4 py-3 w-44">Batch Number *</th>
                <th className="px-4 py-3 w-36">Expiry Date *</th>
                <th className="px-4 py-3 w-24">Qty *</th>
                <th className="px-4 py-3 w-28">Cost/Unit</th>
                {!isReadOnly && <th className="px-4 py-3 w-12"></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-body">
                    No physical inventory lines entered yet. Click "Add Line" or "Upload Sheet".
                  </td>
                </tr>
              ) : lines.map((line, idx) => {
                const item = ppeItems.find(p => p.id === line.ppeItemId);
                return (
                  <React.Fragment key={line.id || idx}>
                  <tr className="hover:bg-canvas/40">
                    <td className="px-4 py-3 align-top">
                      <Select
                        value={line.ppeItemId}
                        onChange={(e) => updateLine(idx, 'ppeItemId', e.target.value)}
                        disabled={isReadOnly}
                        className={errors[`line-${idx}-ppe`] ? 'border-red-500' : ''}
                      >
                        <option value="">Select Item...</option>
                        {ppeItems.filter(p => p.active && !p.deletedAt).map(p => (
                          <option key={p.id} value={p.id}>{p.itemCode} - {p.name}</option>
                        ))}
                      </Select>
                      {errors[`line-${idx}-ppe`] && <p className="text-[10px] text-red-500 mt-1">{errors[`line-${idx}-ppe`]}</p>}
                    </td>

                    <td className="px-4 py-3 align-top">
                      {groupAttrs(line.ppeItemId).length === 0 ? (
                        <span className="text-body text-[11px] italic">{line.ppeItemId ? 'No attributes' : 'Pick an item'}</span>
                      ) : (
                        <div className="space-y-1.5">
                          {groupAttrs(line.ppeItemId).map(a => (
                            <div key={a.id}>
                              <Select
                                value={line.attributes?.[a.id] || ''}
                                onChange={(e) => updateLine(idx, 'attributes', { ...(line.attributes || {}), [a.id]: e.target.value })}
                                disabled={isReadOnly}
                                aria-label={a.name}
                                className={errors[`line-${idx}-attr-${a.id}`] ? 'border-red-500' : ''}
                              >
                                <option value="">{a.name}...</option>
                                {a.values.slice().sort((x, y) => x.sortOrder - y.sortOrder).map(v => <option key={v.id} value={v.id}>{v.value}</option>)}
                              </Select>
                              {errors[`line-${idx}-attr-${a.id}`] && <p className="text-[10px] text-red-500">{errors[`line-${idx}-attr-${a.id}`]}</p>}
                            </div>
                          ))}
                        </div>
                      )}                    </td>

                    <td className="px-4 py-3 align-top">
                      <Input
                        value={line.batchNumber}
                        onChange={(e) => updateLine(idx, 'batchNumber', e.target.value)}
                        disabled={isReadOnly}
                        className={errors[`line-${idx}-batch`] ? 'border-red-500 font-mono text-xs' : 'font-mono text-xs'}
                        placeholder="BATCH-2026-0001"
                      />
                      {errors[`line-${idx}-batch`] && <p className="text-[10px] text-red-500 mt-1">{errors[`line-${idx}-batch`]}</p>}
                    </td>

                    <td className="px-4 py-3 align-top">
                      <Input
                        type="date"
                        value={line.expiryDate || ''}
                        onChange={(e) => updateLine(idx, 'expiryDate', e.target.value)}
                        disabled={isReadOnly}
                        className={errors[`line-${idx}-expiry`] ? 'border-red-500 text-xs' : 'text-xs'}
                      />
                      {errors[`line-${idx}-expiry`] && <p className="text-[10px] text-red-500 mt-1">{errors[`line-${idx}-expiry`]}</p>}
                    </td>

                    <td className="px-4 py-3 align-top">
                      {item?.serialTracked ? (
                        <div className="text-xs font-bold py-2" title="Quantity = serials entered (PPE-057)">
                          {(line.serialNumbers || []).length} {units.find(u => u.id === item.unitId)?.symbol}
                        </div>
                      ) : (
                      <Input
                        type="number"
                        min="1"
                        value={line.quantity || ''}
                        onChange={(e) => updateLine(idx, 'quantity', parseInt(e.target.value, 10) || 0)}
                        disabled={isReadOnly}
                        className={errors[`line-${idx}-qty`] ? 'border-red-500 text-xs' : 'text-xs font-bold'}
                      />
                      )}
                      {errors[`line-${idx}-qty`] && <p className="text-[10px] text-red-500 mt-1">{errors[`line-${idx}-qty`]}</p>}
                    </td>

                    <td className="px-4 py-3 align-top">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={line.costPerUnit || ''}
                        onChange={(e) => updateLine(idx, 'costPerUnit', parseFloat(e.target.value) || 0)}
                        disabled={isReadOnly}
                        className="text-xs font-mono"
                      />
                    </td>

                    {!isReadOnly && (
                      <td className="px-4 py-3 align-top">
                        <button 
                          type="button" 
                          className="text-body hover:text-safety-red p-1 cursor-pointer" 
                          onClick={() => removeLine(idx)}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                  {/* PPE-057: serial entry replaces the quantity for a tracked item */}
                  {item?.serialTracked && (
                    <tr className="bg-canvas/30">
                      <td colSpan={7} className="px-4 pb-4 pt-1">
                        {isReadOnly ? (
                          <div className="flex flex-wrap gap-1.5">
                            {(line.serialNumbers || []).map(sn => (
                              <span key={sn} className="px-2 py-0.5 rounded bg-surface border border-border font-mono text-[11px]">{sn}</span>
                            ))}
                          </div>
                        ) : (
                          <SerialEntryBox
                            id={`ob-serials-${idx}`}
                            ppeItemId={item.id}
                            value={line.serialNumbers || []}
                            onChange={sns => updateLine(idx, 'serialNumbers', sns)}
                            otherLineSerials={lines.filter((l, j) => j !== idx && l.ppeItemId === item.id).flatMap(l => l.serialNumbers || [])}
                          />
                        )}
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {showRejectModal && (
        <div className="fixed inset-0 bg-ink/60 flex items-center justify-center z-50 p-4">
          <div className="bg-surface rounded-lg p-6 max-w-md w-full shadow-2xl border border-border">
            <h3 className="text-sm font-bold text-ink mb-2">Reject Opening Balance Document</h3>
            <p className="text-xs text-body mb-3">Provide a formal audit reason for rejecting this count (min 20 characters).</p>
            <textarea
              className="input-base min-h-[90px] mb-3 text-xs"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="State discrepancies or audit review findings..."
            />
            <div className="flex justify-end space-x-2">
              <Button variant="secondary" size="sm" onClick={() => setShowRejectModal(false)}>Cancel</Button>
              <Button variant="destructive" size="sm" onClick={handleReject} disabled={rejectReason.length < 20}>
                Confirm Rejection
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
