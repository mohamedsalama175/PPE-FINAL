import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { usePPEStore } from '../store/useStore';
import { PageHeader } from '../components/layout/PageHeader';
import { FormSection, FormGroup } from '../components/ui/FormSection';
import { Select } from '../components/ui/Select';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { SignatureModal } from '../components/ui/SignatureModal';
import { useToastStore } from '../store/toastStore';
import { format, addDays } from 'date-fns';
import { Plus, Trash2 } from 'lucide-react';
import { SerialPicker } from '../components/serials/SerialPicker';

interface LoanItemLine {
  id: string;
  ppeItemId: string;
  quantity: number;
  locationId: string; // BD-I470: each line defaults to a Used-type location, another allowed one can be picked
  serialIds?: string[]; // PPE-058: tracked item, quantity = serials picked
}

export default function IssueLoanForm() {
  const navigate = useNavigate();
  const { ppeItems, locations, employees, currentUser, issueLoan, batches, stockBalances, units, inStockSerials } = usePPEStore();
  const itemOf = (id: string) => ppeItems.find(p => p.id === id);
  const sym = (id: string) => units.find(u => u.id === itemOf(id)?.unitId)?.symbol || '';
  const addToast = useToastStore(s => s.addToast);

  const isStoreKeeper = currentUser.role === 'Store Keeper';
  const myLocations = React.useMemo(
    () => (isStoreKeeper ? locations.filter(l => l.assignedStoreKeeperIds.includes(currentUser.id)) : locations)
      .filter(l => l.active && !l.deletedAt && l.stockCondition !== 'Scrap' && l.locationType !== 'Scrap'),
    [isStoreKeeper, locations, currentUser.id]
  );

  // PPE-036: a line's location defaults to a Used-flag location
  const defaultLocation = React.useMemo(
    () => myLocations.find(l => l.stockCondition === 'Used' || l.locationType === 'Used') || myLocations[0],
    [myLocations]
  );

  const [holderName, setHolderName] = React.useState('');
  const [holderType, setHolderType] = React.useState<'Visitor' | 'Contractor'>('Visitor');
  const [companyName, setCompanyName] = React.useState('');
  const [contactNumber, setContactNumber] = React.useState('');
  const [nationalId, setNationalId] = React.useState('');
  const [hostEmployeeId, setHostEmployeeId] = React.useState(employees.find(e => e.active)?.id || '');
  const [expectedReturnDate, setExpectedReturnDate] = React.useState(format(addDays(new Date(), 1), 'yyyy-MM-dd'));

  const newLine = (): LoanItemLine => ({ id: String(Date.now() + Math.random()), ppeItemId: ppeItems[0]?.id || '', quantity: 1, locationId: defaultLocation?.id || '' });
  const [lines, setLines] = React.useState<LoanItemLine[]>(() => [newLine()]);

  const [receiverSignature, setReceiverSignature] = React.useState('');
  const [storeKeeperSignature, setStoreKeeperSignature] = React.useState('');
  const [activeSigner, setActiveSigner] = React.useState<'receiver' | 'storeKeeper' | null>(null);

  const handleAddLine = () => setLines(prev => [...prev, newLine()]);
  const handleRemoveLine = (id: string) => { if (lines.length > 1) setLines(prev => prev.filter(l => l.id !== id)); };
  const handleLineChange = (id: string, field: keyof LoanItemLine, value: any) => {
    setLines(prev => prev.map(l => {
      if (l.id !== id) return l;
      const next = { ...l, [field]: value };
      if (field === 'ppeItemId' || field === 'locationId') next.serialIds = []; // new item or location means new serial choices
      if (field === 'serialIds') next.quantity = (value as string[]).length;
      return next;
    }));
  };

  const availableAt = (ppeItemId: string, locationId: string) => {
    const bal = stockBalances.find(b => b.ppeItemId === ppeItemId && b.locationId === locationId);
    return bal ? Math.max(0, bal.quantityOnHand - (bal.quarantinedOnHand || 0)) : 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!holderName.trim()) { addToast('Recipient name is required.', 'error'); return; }
    if (!companyName.trim()) { addToast('Recipient company is required.', 'error'); return; }
    if (!contactNumber.trim()) { addToast('Recipient phone is required: it is used to call for the return.', 'error'); return; }
    if (!hostEmployeeId) { addToast('Host employee is required.', 'error'); return; }
    if (lines.length === 0) { addToast('At least one item line must be added.', 'error'); return; }

    // Stock for every line (lines of one item at one location share the same stock)
    const wanted = new Map<string, number>();
    for (const line of lines) {
      const item = itemOf(line.ppeItemId);
      if (!line.locationId) { addToast('Pick a location for every line.', 'error'); return; }
      if (item?.serialTracked) {
        if (!(line.serialIds || []).length) { addToast(`Pick the serial numbers for ${item.name}.`, 'error'); return; }
        continue;
      }
      const key = `${line.ppeItemId}|${line.locationId}`;
      wanted.set(key, (wanted.get(key) || 0) + line.quantity);
    }
    for (const [key, qty] of wanted) {
      const [itemId, locId] = key.split('|');
      const avail = availableAt(itemId, locId);
      if (avail < qty) {
        addToast(`Insufficient stock for ${itemOf(itemId)?.name || 'item'} at ${locations.find(l => l.id === locId)?.name || 'this location'} (Available: ${avail}, Requested: ${qty}).`, 'error');
        return;
      }
    }

    if (!receiverSignature || !storeKeeperSignature) {
      addToast('Both signatures (Store Keeper and recipient) are required for a loan.', 'error');
      return;
    }

    // Assign FIFO batches
    const items = lines.map(line => {
      const tracked = itemOf(line.ppeItemId)?.serialTracked;
      const batch = batches
        .filter(b => b.ppeItemId === line.ppeItemId && b.locationId === line.locationId && b.availableQty >= line.quantity && b.status === 'Active')
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0];
      return {
        ppeItemId: line.ppeItemId,
        quantity: tracked ? (line.serialIds || []).length : line.quantity,
        locationId: line.locationId,
        batchNumber: tracked ? undefined : batch?.batchNumber,
        serialIds: tracked ? line.serialIds : undefined,
      };
    });

    const res = issueLoan({
      holderName: holderName.trim(),
      holderType,
      companyName: companyName.trim(),
      contactNumber: contactNumber.trim(),
      nationalId: nationalId.trim() || undefined,
      hostEmployeeId,
      locationId: lines[0].locationId,
      expectedReturnDate: new Date(expectedReturnDate).toISOString(),
      items,
      storeKeeperSignature,
      receiverSignature,
      issuedBy: currentUser.id,
    });

    if (!res.success) { addToast(res.message || 'Loan failed.', 'error'); return; }
    addToast(`Loan recorded (${res.reference}). The items are in the recipient's custody.`, 'success');
    navigate('/issuances/open-loans');
  };

  const SignatureBox = ({ who, sig }: { who: 'receiver' | 'storeKeeper'; sig: string }) => (
    <div className="border border-border rounded-lg p-4 flex flex-col items-center justify-center min-h-[140px] bg-canvas">
      <div className="text-xs font-bold uppercase tracking-wider text-body mb-3">{who === 'receiver' ? 'Recipient Signature' : 'Store Keeper Signature'}</div>
      {sig ? (
        <div className="flex flex-col items-center">
          <img src={sig} alt={who} className="h-14 max-w-[180px] border border-border rounded bg-white shadow-sm mb-2" />
          <button type="button" onClick={() => setActiveSigner(who)} className="text-[11px] text-accent hover:underline cursor-pointer">Redraw Signature</button>
        </div>
      ) : (
        <Button type="button" variant="secondary" size="sm" onClick={() => setActiveSigner(who)}>Tap to Sign ({who === 'receiver' ? 'Recipient' : 'Store Keeper'})</Button>
      )}
    </div>
  );

  return (
    <div className="max-w-3xl space-y-6 pb-20">
      <PageHeader
        title="Issue PPE as a Loan (BD-I470)"
        subtitle="Visitor or contractor loan: several item lines, custody on the recipient, both sign"
        onBack={() => navigate('/issuances')}
      />

      <form onSubmit={handleSubmit} className="space-y-6">
        <FormSection title="Recipient & Host Details" description="Custody is on the recipient. The host employee is a reference only: a lost or damaged item is never recorded against the host.">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormGroup label="Recipient Name *">
              <Input value={holderName} onChange={e => setHolderName(e.target.value)} required placeholder="e.g. Michael Smith" />
            </FormGroup>
            <FormGroup label="Recipient Type *">
              <Select value={holderType} onChange={e => setHolderType(e.target.value as 'Visitor' | 'Contractor')}>
                <option value="Visitor">Visitor</option>
                <option value="Contractor">Contractor</option>
              </Select>
            </FormGroup>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <FormGroup label="Company *">
              <Input value={companyName} onChange={e => setCompanyName(e.target.value)} required placeholder="e.g. ABC Construction" />
            </FormGroup>
            <FormGroup label="Phone *">
              <Input value={contactNumber} onChange={e => setContactNumber(e.target.value)} required placeholder="01001234567" />
            </FormGroup>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <FormGroup label="National ID / Passport (optional)">
              <Input value={nationalId} onChange={e => setNationalId(e.target.value)} placeholder="Card or passport no." />
            </FormGroup>
            <FormGroup label="Host Employee *">
              <Select value={hostEmployeeId} onChange={e => setHostEmployeeId(e.target.value)}>
                {employees.filter(e => e.active).map(emp => (
                  <option key={emp.id} value={emp.id}>{emp.name} ({emp.employeeCode})</option>
                ))}
              </Select>
            </FormGroup>
          </div>

          <div className="mt-4">
            <FormGroup label="Expected Return Date *">
              <Input type="date" value={expectedReturnDate} onChange={e => setExpectedReturnDate(e.target.value)} required min={format(new Date(), 'yyyy-MM-dd')} className="w-48" />
            </FormGroup>
          </div>
        </FormSection>

        <FormSection title="Loan Item Lines" description="Add one or more items with quantity and location. If the Used location has no stock, pick any other location you are assigned to.">
          <div className="space-y-3">
            {lines.map((line, index) => {
              const item = itemOf(line.ppeItemId);
              return (
                <div key={line.id} className="space-y-2">
                  <div className="p-3 bg-canvas border border-border rounded flex flex-wrap sm:flex-nowrap items-center gap-3">
                    <span className="text-xs font-bold text-body font-mono w-6">#{index + 1}</span>
                    <div className="flex-1 min-w-[160px]">
                      <Select value={line.ppeItemId} onChange={e => handleLineChange(line.id, 'ppeItemId', e.target.value)}>
                        {ppeItems.filter(p => p.active && !p.deletedAt).map(p => (
                          <option key={p.id} value={p.id}>{p.name} ({p.itemCode})</option>
                        ))}
                      </Select>
                    </div>
                    <div className="w-44">
                      <Select value={line.locationId} onChange={e => handleLineChange(line.id, 'locationId', e.target.value)} aria-label="Location">
                        {myLocations.map(l => (
                          <option key={l.id} value={l.id}>{l.name} [{l.stockCondition}]</option>
                        ))}
                      </Select>
                    </div>
                    <div className="w-28 flex items-center gap-1">
                      {item?.serialTracked ? (
                        <span className="text-xs font-bold" title="Quantity = serials picked">{(line.serialIds || []).length} {sym(line.ppeItemId)}</span>
                      ) : (
                        <>
                          <Input type="number" min="1" value={line.quantity} onChange={e => handleLineChange(line.id, 'quantity', parseInt(e.target.value, 10) || 1)} aria-label="Quantity" />
                          <span className="text-xs text-body">{sym(line.ppeItemId)}</span>
                        </>
                      )}
                    </div>
                    <span className="text-[10px] text-body w-16 text-right">Avail: {item?.serialTracked ? inStockSerials(line.ppeItemId, line.locationId).length : availableAt(line.ppeItemId, line.locationId)}</span>
                    <Button type="button" variant="ghost" size="sm" className="text-safety-red hover:bg-safety-red/10" onClick={() => handleRemoveLine(line.id)} disabled={lines.length <= 1}>
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                  {item?.serialTracked && (
                    <SerialPicker
                      ppeItemId={line.ppeItemId}
                      candidates={inStockSerials(line.ppeItemId, line.locationId).filter(u => !lines.some(o => o.id !== line.id && o.serialIds?.includes(u.id)))}
                      value={line.serialIds || []}
                      onChange={ids => handleLineChange(line.id, 'serialIds', ids)}
                    />
                  )}
                </div>
              );
            })}

            <Button type="button" variant="secondary" size="sm" onClick={handleAddLine} className="mt-2">
              <Plus className="w-4 h-4 mr-1.5" /> Add Another Item Line
            </Button>
          </div>
        </FormSection>

        <FormSection title="Signatures" description="Both the Store Keeper and the recipient must sign. The loan is in the recipient's custody once signed.">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <SignatureBox who="receiver" sig={receiverSignature} />
            <SignatureBox who="storeKeeper" sig={storeKeeperSignature} />
          </div>
        </FormSection>

        <div className="pt-4 flex justify-end gap-3 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => navigate('/issuances')}>Cancel</Button>
          <Button type="submit" disabled={!receiverSignature || !storeKeeperSignature}>Complete Loan</Button>
        </div>
      </form>

      <SignatureModal
        isOpen={!!activeSigner}
        title={activeSigner === 'receiver' ? 'Recipient Signature' : 'Store Keeper Signature'}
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
