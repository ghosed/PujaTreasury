import React, { useEffect, useMemo, useState } from 'react';
import { Link2, Loader2, Lock, Plus, Search, Unlink, X } from 'lucide-react';
import { IncomeLookups, IncomeRecord } from '../../types/income';
import { AllocationSummary, ReconLink } from '../../types/reconciliation';
import { getIncomeSubCategoryOptions } from '../../utils/incomeProcessor';
import {
  bankEntryKey,
  fromCents,
  parseExactAmountQueryCents,
  RECON_PENNY_TOLERANCE_CENTS,
  reconPairKey,
  toCents,
} from '../../utils/reconAllocations';
import { BankLedgerEntry } from '../../utils/reconciler';

interface IncomeEntryModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  initialRecord: IncomeRecord | null;
  generatedIncId: string;
  lookups: IncomeLookups;
  allocationSummary?: AllocationSummary;
  bankEntries?: BankLedgerEntry[];
  bankAllocMap?: Map<string, AllocationSummary>;
  isLoadingPartnerBank?: boolean;
  isMutatingLink?: boolean;
  onClose: () => void;
  onSubmit: (record: IncomeRecord) => void;
  onAddBankLink?: (
    income: IncomeRecord,
    bankEntry: BankLedgerEntry,
    allocatedAmount: number,
    notes: string
  ) => Promise<void>;
  onUnlinkBank?: (income: IncomeRecord, link: ReconLink) => Promise<void>;
}

function formatUsd(val: number): string {
  return val.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const IncomeEntryModal: React.FC<IncomeEntryModalProps> = ({
  isOpen,
  mode,
  initialRecord,
  generatedIncId,
  lookups,
  allocationSummary,
  bankEntries = [],
  bankAllocMap,
  isLoadingPartnerBank = false,
  isMutatingLink = false,
  onClose,
  onSubmit,
  onAddBankLink,
  onUnlinkBank,
}) => {
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [subCategory, setSubCategory] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState('');
  const [puja, setPuja] = useState('');
  const [paymentMode, setPaymentMode] = useState('');
  const [reconSource, setReconSource] = useState('');
  const [reconSourceId, setReconSourceId] = useState('');
  const [isRecon, setIsRecon] = useState<'Yes' | 'No'>('No');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Add Bank Deposit/Payment Link picker state
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [pickedBank, setPickedBank] = useState<BankLedgerEntry | null>(null);
  const [allocAmountStr, setAllocAmountStr] = useState('');
  const [linkNotes, setLinkNotes] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setLinkError(null);
    setShowBankPicker(false);
    setPickedBank(null);
    setAllocAmountStr('');
    setLinkNotes('');
    setBankSearch('');
    if (mode === 'edit' && initialRecord) {
      setDate(initialRecord.date || todayIso());
      setAmount(initialRecord.amount ? String(initialRecord.amount) : '');
      setCategory(initialRecord.category);
      setSubCategory(initialRecord.subCategory);
      setDescription(initialRecord.description);
      setStatus(initialRecord.status);
      setPuja(initialRecord.puja);
      setPaymentMode(initialRecord.paymentMode);
      setReconSource(initialRecord.reconSource);
      setReconSourceId(initialRecord.reconSourceId);
      setIsRecon(
        allocationSummary && allocationSummary.links.length > 0
          ? allocationSummary.derivedIsRecon
          : initialRecord.isRecon === 'Yes' || Boolean(initialRecord.reconSourceId.trim())
            ? 'Yes'
            : 'No'
      );
      setNotes(initialRecord.notes ?? '');
    } else {
      setDate(todayIso());
      setAmount('');
      setCategory(lookups.categories[0] ?? '');
      setSubCategory('');
      setDescription('');
      setStatus(lookups.statuses[0] ?? 'Received');
      setPuja('');
      setPaymentMode('');
      setReconSource('');
      setReconSourceId('');
      setIsRecon('No');
      setNotes('');
    }
  }, [isOpen, mode, initialRecord, lookups, allocationSummary]);

  const subCategoryOptions = useMemo(
    () => getIncomeSubCategoryOptions(lookups, category),
    [lookups, category]
  );

  const bankByIdMap = useMemo(() => {
    const m = new Map<string, BankLedgerEntry>();
    for (const entry of bankEntries) {
      const k = entry.tx.uniqueId.trim().toLowerCase();
      if (k && !m.has(k)) m.set(k, entry);
    }
    return m;
  }, [bankEntries]);

  const incomeRemainingCents = useMemo(() => {
    if (allocationSummary) return allocationSummary.remainingCents;
    if (initialRecord) return toCents(Math.abs(initialRecord.amount));
    return 0;
  }, [allocationSummary, initialRecord]);

  const candidateBanks = useMemo(() => {
    if (!initialRecord) return [];
    const existingPairs = new Set(
      (allocationSummary?.links ?? []).map((l) =>
        reconPairKey(l.bankUniqueId, l.targetType, l.targetId)
      )
    );
    const q = bankSearch.trim().toLowerCase();
    const queryAmountCents = parseExactAmountQueryCents(bankSearch);

    return bankEntries
      .filter((entry) => {
        if (
          entry.tx.transactionType !== 'Income' ||
          entry.tx.reviewStatus === 'discarded' ||
          typeof entry.tx.sheetRowNumber !== 'number' ||
          entry.tx.sheetRowNumber < 1
        ) {
          return false;
        }
        const pKey = reconPairKey(entry.tx.uniqueId, 'Income', initialRecord.incId);
        if (existingPairs.has(pKey)) return false;

        const bSummary = bankAllocMap?.get(bankEntryKey(entry));
        const rem = bSummary ? bSummary.remainingCents : Math.abs(entry.tx.amountCents);
        if (rem <= RECON_PENNY_TOLERANCE_CENTS) return false;

        if (!q) return true;
        const fullCents = Math.abs(entry.tx.amountCents);
        const matchesExactAmount =
          queryAmountCents !== null &&
          (rem === queryAmountCents || fullCents === queryAmountCents);
        if (matchesExactAmount) return true;

        const hay =
          `${entry.tab} ${entry.tx.uniqueId} ${entry.tx.date} ${entry.tx.source} ${entry.tx.referenceNumber} ${entry.tx.description} ${entry.tx.notes ?? ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aSummary = bankAllocMap?.get(bankEntryKey(a));
        const aRem = aSummary ? aSummary.remainingCents : Math.abs(a.tx.amountCents);
        const bSummary = bankAllocMap?.get(bankEntryKey(b));
        const bRem = bSummary ? bSummary.remainingCents : Math.abs(b.tx.amountCents);

        if (queryAmountCents !== null) {
          const aQueryMatch =
            aRem === queryAmountCents || Math.abs(a.tx.amountCents) === queryAmountCents
              ? 1
              : 0;
          const bQueryMatch =
            bRem === queryAmountCents || Math.abs(b.tx.amountCents) === queryAmountCents
              ? 1
              : 0;
          if (bQueryMatch !== aQueryMatch) return bQueryMatch - aQueryMatch;
        }

        const aExact = Math.abs(aRem - incomeRemainingCents) <= 1 ? 1 : 0;
        const bExact = Math.abs(bRem - incomeRemainingCents) <= 1 ? 1 : 0;
        if (bExact !== aExact) return bExact - aExact;
        const aSameDate = a.tx.date === initialRecord.date ? 1 : 0;
        const bSameDate = b.tx.date === initialRecord.date ? 1 : 0;
        if (bSameDate !== aSameDate) return bSameDate - aSameDate;
        return b.tx.date.localeCompare(a.tx.date);
      })
      .slice(0, 60);
  }, [initialRecord, allocationSummary, bankEntries, bankAllocMap, bankSearch, incomeRemainingCents]);

  // Reset Sub Category if current selection is not valid for the newly chosen Category
  const handleCategoryChange = (nextCategory: string) => {
    setCategory(nextCategory);
    const nextSubs = getIncomeSubCategoryOptions(lookups, nextCategory);
    if (
      subCategory &&
      nextSubs.length > 0 &&
      !nextSubs.some((s) => s.toLowerCase() === subCategory.toLowerCase())
    ) {
      setSubCategory('');
    }
  };

  if (!isOpen) return null;

  const displayIncId =
    mode === 'edit' && initialRecord ? initialRecord.incId : generatedIncId;

  const hasManagedLinks = (allocationSummary?.links.length ?? 0) > 0;
  const isFullLinked = allocationSummary?.status === 'full';
  const isPartialLinked = allocationSummary?.status === 'partial';
  const isLegacyLinked = !hasManagedLinks && reconSourceId.trim() !== '';
  const isIsReconLocked = isFullLinked || isPartialLinked || isLegacyLinked;
  const effectiveIsRecon: 'Yes' | 'No' = isPartialLinked
    ? 'No'
    : isFullLinked || isLegacyLinked
      ? 'Yes'
      : isRecon;

  const canManageBankLinks =
    mode === 'edit' &&
    Boolean(initialRecord?.sheetRowNumber) &&
    Boolean(onAddBankLink) &&
    Boolean(onUnlinkBank);

  const handleSelectPartnerBank = (entry: BankLedgerEntry) => {
    setLinkError(null);
    setPickedBank(entry);
    const bSummary = bankAllocMap?.get(bankEntryKey(entry));
    const bRemCents = bSummary ? bSummary.remainingCents : Math.abs(entry.tx.amountCents);
    const suggestedCents = Math.min(incomeRemainingCents, bRemCents);
    setAllocAmountStr(fromCents(suggestedCents).toFixed(2));
  };

  const handleConfirmAddBankLink = async () => {
    if (!initialRecord || !pickedBank || !onAddBankLink) return;
    const parsed = Number(allocAmountStr);
    const allocCents = toCents(parsed);
    if (!Number.isFinite(parsed) || allocCents <= 0) {
      setLinkError('Enter a positive Allocated Amount.');
      return;
    }
    if (allocCents > incomeRemainingCents + RECON_PENNY_TOLERANCE_CENTS) {
      setLinkError(
        `Amount exceeds Income remaining balance (${formatUsd(fromCents(incomeRemainingCents))}).`
      );
      return;
    }
    const bSummary = bankAllocMap?.get(bankEntryKey(pickedBank));
    const bRemCents = bSummary
      ? bSummary.remainingCents
      : Math.abs(pickedBank.tx.amountCents);
    if (allocCents > bRemCents + RECON_PENNY_TOLERANCE_CENTS) {
      setLinkError(
        `Amount exceeds Bank deposit remaining balance (${formatUsd(fromCents(bRemCents))}).`
      );
      return;
    }

    setLinkError(null);
    try {
      await onAddBankLink(initialRecord, pickedBank, fromCents(allocCents), linkNotes.trim());
      setShowBankPicker(false);
      setPickedBank(null);
      setAllocAmountStr('');
      setLinkNotes('');
      setBankSearch('');
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Failed to link bank deposit.');
    }
  };

  const handleUnlinkClick = async (link: ReconLink) => {
    if (!initialRecord || !onUnlinkBank) return;
    setLinkError(null);
    try {
      await onUnlinkBank(initialRecord, link);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Failed to unlink bank deposit.');
    }
  };

  const ensureOptionIncluded = (options: string[], current: string): string[] => {
    if (!current.trim()) return options;
    if (options.some((o) => o.toLowerCase() === current.trim().toLowerCase())) {
      return options;
    }
    return [current.trim(), ...options];
  };

  const categoryOptions = ensureOptionIncluded(lookups.categories, category);
  const statusOptions = ensureOptionIncluded(lookups.statuses, status);
  const pujaOptions = ensureOptionIncluded(lookups.pujas, puja);
  const paymentModeOptions = ensureOptionIncluded(lookups.paymentModes, paymentMode);
  const effectiveSubOptions = ensureOptionIncluded(subCategoryOptions, subCategory);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAmt = Number(amount);
    if (!date.trim()) {
      setError('Date is required.');
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setError('Amount must be a positive number.');
      return;
    }
    if (!category.trim()) {
      setError('Category is required.');
      return;
    }
    if (!description.trim()) {
      setError('Description is required.');
      return;
    }
    if (!status.trim()) {
      setError('Status is required.');
      return;
    }

    const record: IncomeRecord = {
      sheetRowNumber: mode === 'edit' && initialRecord ? initialRecord.sheetRowNumber : null,
      incId: displayIncId,
      date: date.trim(),
      amount: Math.round(parsedAmt * 100) / 100,
      category: category.trim(),
      subCategory: subCategory.trim(),
      description: description.trim(),
      status: status.trim(),
      puja: puja.trim(),
      paymentMode: paymentMode.trim(),
      reconSource: reconSource.trim(),
      reconSourceId: reconSourceId.trim(),
      isRecon: isIsReconLocked ? effectiveIsRecon : isRecon,
      notes: notes.trim(),
      rawRowValues: mode === 'edit' && initialRecord ? initialRecord.rawRowValues : undefined,
      sourceOrigin: mode === 'edit' && initialRecord ? initialRecord.sourceOrigin : 'manual',
    };

    onSubmit(record);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="income-entry-modal-title"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="income-entry-modal-title" className="text-base font-semibold text-slate-900">
              {mode === 'edit' ? 'Edit Income Record' : 'Add Manual Income Entry'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {mode === 'edit'
                ? 'Inc_ID is locked. Changes save directly back to the Income_Ledger Google Sheet.'
                : 'A unique Inc_ID is generated automatically. Dropdown options load from LookUp & CatSubcat.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="Close income form"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {/* Unique ID banner (always read-only) */}
          <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Inc_ID (Unique, Read-Only)</span>
            </div>
            <span className="font-mono text-xs font-semibold text-slate-900">{displayIncId}</span>
          </div>

          {/* Linked Bank Deposits Panel (for sheet-saved Income records in edit mode) */}
          {canManageBankLinks && initialRecord && (
            <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Link2 className="h-4 w-4 text-teal-700" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-900">
                    Linked Bank Deposits
                  </span>
                  {isFullLinked ? (
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      Fully Reconciled ({formatUsd(allocationSummary?.allocatedAmount ?? 0)})
                    </span>
                  ) : isPartialLinked ? (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                      Partial · {formatUsd(allocationSummary?.allocatedAmount ?? 0)} /{' '}
                      {formatUsd(Math.abs(initialRecord.amount))} (
                      {formatUsd(allocationSummary?.remainingAmount ?? 0)} remaining)
                    </span>
                  ) : (
                    <span className="rounded bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      Unlinked · {formatUsd(Math.abs(initialRecord.amount))} remaining
                    </span>
                  )}
                </div>

                {incomeRemainingCents > RECON_PENNY_TOLERANCE_CENTS && (
                  <button
                    type="button"
                    disabled={isMutatingLink}
                    onClick={() => {
                      setShowBankPicker((v) => !v);
                      setLinkError(null);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-teal-700 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    {showBankPicker ? 'Hide Picker' : 'Add Bank Deposit'}
                  </button>
                )}
              </div>

              {linkError && (
                <div
                  role="alert"
                  className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                >
                  {linkError}
                </div>
              )}

              {hasManagedLinks && (
                <div className="divide-y divide-slate-200 overflow-hidden rounded border border-slate-200 bg-white">
                  {allocationSummary!.links.map((link) => {
                    const bankPartner = bankByIdMap.get(link.bankUniqueId.trim().toLowerCase());
                    return (
                      <div
                        key={link.linkId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-sans font-medium text-slate-700">
                              {link.bankTab}
                            </span>
                            <span className="font-semibold text-teal-700">{link.bankUniqueId}</span>
                            {bankPartner && (
                              <>
                                <span className="text-slate-400">·</span>
                                <span className="text-slate-600">{bankPartner.tx.date}</span>
                                <span className="text-slate-400">·</span>
                                <span className="font-sans text-slate-600">
                                  {bankPartner.tx.source}
                                </span>
                              </>
                            )}
                          </div>
                          {bankPartner && (
                            <div className="mt-0.5 truncate text-[11px] text-slate-600">
                              {bankPartner.tx.description}
                              {bankPartner.tx.referenceNumber
                                ? ` (Ref #${bankPartner.tx.referenceNumber})`
                                : ''}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                            {formatUsd(link.allocatedAmount)}
                          </span>
                          <button
                            type="button"
                            disabled={isMutatingLink}
                            onClick={() => void handleUnlinkClick(link)}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            <Unlink className="h-3 w-3" aria-hidden="true" />
                            Unlink
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {showBankPicker && (
                <div className="space-y-3 rounded border border-teal-200 bg-white p-3">
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={bankSearch}
                      onChange={(e) => setBankSearch(e.target.value)}
                      placeholder="Search Bank Income deposits (Puja & Regular) by ID, exact amount, Ref #, description, date..."
                      className="w-full rounded border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                    />
                  </div>

                  {isLoadingPartnerBank ? (
                    <div className="flex items-center justify-center gap-2 py-4 text-xs text-slate-500">
                      <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                      Loading Bank Ledger deposits...
                    </div>
                  ) : candidateBanks.length === 0 ? (
                    <div className="py-3 text-center text-xs text-slate-500">
                      No open Bank Ledger income deposits match your search.
                    </div>
                  ) : (
                    <div className="max-h-40 divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200">
                      {candidateBanks.map((entry) => {
                        const isPicked = pickedBank?.tx.uniqueId === entry.tx.uniqueId;
                        const bSummary = bankAllocMap?.get(bankEntryKey(entry));
                        const rem = bSummary
                          ? bSummary.remainingAmount
                          : Math.abs(entry.tx.amount);
                        return (
                          <button
                            key={bankEntryKey(entry)}
                            type="button"
                            onClick={() => handleSelectPartnerBank(entry)}
                            className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                              isPicked ? 'bg-teal-50 text-teal-950' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                                <span className="font-semibold text-slate-700">{entry.tab}</span>
                                <span className="text-slate-400">·</span>
                                <span className="text-slate-600">{entry.tx.date}</span>
                                <span className="text-slate-400">·</span>
                                <span className="font-sans text-slate-600">{entry.tx.source}</span>
                                {entry.tx.referenceNumber && (
                                  <>
                                    <span className="text-slate-400">·</span>
                                    <span className="text-slate-500">
                                      #{entry.tx.referenceNumber}
                                    </span>
                                  </>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-slate-700">
                                {entry.tx.description}
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                              {formatUsd(rem)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {pickedBank && (
                    <div className="grid grid-cols-1 gap-2 rounded border border-slate-200 bg-slate-50 p-2.5 sm:grid-cols-3">
                      <div>
                        <label
                          htmlFor="inc-add-bank-amt"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          Allocated Amount ($)
                        </label>
                        <input
                          id="inc-add-bank-amt"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={allocAmountStr}
                          onChange={(e) => setAllocAmountStr(e.target.value)}
                          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="inc-add-bank-notes"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          Link Notes
                        </label>
                        <input
                          id="inc-add-bank-notes"
                          type="text"
                          value={linkNotes}
                          onChange={(e) => setLinkNotes(e.target.value)}
                          placeholder="Optional..."
                          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="button"
                          disabled={isMutatingLink}
                          onClick={() => void handleConfirmAddBankLink()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
                        >
                          {isMutatingLink ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Linking...
                            </>
                          ) : (
                            'Link Deposit'
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Mandatory Fields */}
          <div>
            <h3 className="mb-3 text-xs font-semibold tracking-tight text-slate-900">
              Mandatory Fields
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="inc-date" className="block text-xs font-medium text-slate-700">
                  Date <span className="text-red-600">*</span>
                </label>
                <input
                  id="inc-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="inc-amount" className="block text-xs font-medium text-slate-700">
                  Amount (USD) <span className="text-red-600">*</span>
                </label>
                <input
                  id="inc-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="inc-category" className="block text-xs font-medium text-slate-700">
                  Category <span className="text-red-600">*</span>
                </label>
                {categoryOptions.length > 0 ? (
                  <select
                    id="inc-category"
                    value={category}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                    required
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="">Select category...</option>
                    {categoryOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="inc-category"
                    type="text"
                    value={category}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                    required
                    placeholder="Enter category"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                )}
              </div>

              <div>
                <label htmlFor="inc-status" className="block text-xs font-medium text-slate-700">
                  Status <span className="text-red-600">*</span>
                </label>
                <select
                  id="inc-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  required
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="">Select status...</option>
                  {statusOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="inc-desc" className="block text-xs font-medium text-slate-700">
                  Description <span className="text-red-600">*</span>
                </label>
                <input
                  id="inc-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  required
                  placeholder="Donor, membership, sponsorship, or income details"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Optional Fields */}
          <div className="border-t border-slate-200 pt-4">
            <h3 className="mb-3 text-xs font-semibold tracking-tight text-slate-900">
              Optional Fields
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="inc-subcat" className="block text-xs font-medium text-slate-700">
                  Sub Category{' '}
                  <span className="font-normal text-slate-400">
                    ({subCategoryOptions.length > 0 ? 'Mapped from CatSubcat' : 'Optional'})
                  </span>
                </label>
                {effectiveSubOptions.length > 0 ? (
                  <select
                    id="inc-subcat"
                    value={subCategory}
                    onChange={(e) => setSubCategory(e.target.value)}
                    disabled={!category}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
                  >
                    <option value="">— None —</option>
                    {effectiveSubOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="inc-subcat"
                    type="text"
                    value={subCategory}
                    onChange={(e) => setSubCategory(e.target.value)}
                    placeholder={
                      category ? 'No CatSubcat mapping — type optional value' : 'Select Category first'
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                )}
              </div>

              <div>
                <label htmlFor="inc-puja" className="block text-xs font-medium text-slate-700">
                  Puja
                </label>
                {pujaOptions.length > 0 ? (
                  <select
                    id="inc-puja"
                    value={puja}
                    onChange={(e) => setPuja(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="">— None —</option>
                    {pujaOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="inc-puja"
                    type="text"
                    value={puja}
                    onChange={(e) => setPuja(e.target.value)}
                    placeholder="Optional Puja event"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                )}
              </div>

              <div>
                <label htmlFor="inc-mode" className="block text-xs font-medium text-slate-700">
                  Payment Mode
                </label>
                {paymentModeOptions.length > 0 ? (
                  <select
                    id="inc-mode"
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="">— None —</option>
                    {paymentModeOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="inc-mode"
                    type="text"
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value)}
                    placeholder="e.g. Zelle, Check, Cash, Stripe"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                )}
              </div>

              <div>
                <label htmlFor="inc-recon-source" className="block text-xs font-medium text-slate-700">
                  Recon Source
                </label>
                <input
                  id="inc-recon-source"
                  type="text"
                  value={reconSource}
                  onChange={(e) => setReconSource(e.target.value)}
                  disabled={hasManagedLinks}
                  placeholder="e.g. Puja Bank, Regular Bank"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>

              <div>
                <label htmlFor="inc-recon-id" className="block text-xs font-medium text-slate-700">
                  Recon Source_ID
                  {hasManagedLinks && (
                    <span className="ml-1.5 font-normal text-slate-500">
                      (Synced from Linked Bank Deposits)
                    </span>
                  )}
                </label>
                <input
                  id="inc-recon-id"
                  type="text"
                  value={reconSourceId}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setReconSourceId(nextVal);
                    if (nextVal.trim() !== '' && !hasManagedLinks) {
                      setIsRecon('Yes');
                    }
                  }}
                  disabled={hasManagedLinks}
                  placeholder="Optional reference or transaction ID"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>

              <div>
                <label htmlFor="inc-is-recon" className="block text-xs font-medium text-slate-700">
                  Is_Recon
                  {isFullLinked && (
                    <span className="ml-1.5 font-normal text-emerald-700">
                      (Locked to Yes while fully linked)
                    </span>
                  )}
                  {isPartialLinked && (
                    <span className="ml-1.5 font-normal text-amber-700">
                      (Locked to No while partially linked)
                    </span>
                  )}
                  {isLegacyLinked && (
                    <span className="ml-1.5 font-normal text-emerald-700">
                      (Locked to Yes while linked)
                    </span>
                  )}
                </label>
                <select
                  id="inc-is-recon"
                  value={effectiveIsRecon}
                  onChange={(e) => setIsRecon(e.target.value === 'Yes' ? 'Yes' : 'No')}
                  disabled={isIsReconLocked}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none disabled:bg-slate-100 disabled:text-slate-600"
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="inc-notes" className="block text-xs font-medium text-slate-700">
                  Notes
                </label>
                <input
                  id="inc-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional notes, donor name, or remarks"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {error && (
            <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
            >
              {mode === 'edit' ? 'Review & Save Changes' : 'Review & Add Income'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
