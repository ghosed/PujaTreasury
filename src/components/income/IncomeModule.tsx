import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  IncomeCsvColumnMapping,
  IncomeLookups,
  IncomeMutationAction,
  IncomeRecord,
  IncomeSheetMeta,
  UploadedIncomeCsv,
} from '../../types/income';
import { parseCsvText } from '../../utils/csvParser';
import {
  appendIncomeRecords,
  fetchIncomeWorkspace,
  INCOME_SPREADSHEET_ID,
  updateIncomeIsRecon,
  updateIncomeRecord,
} from '../../services/incomeSheets';
import {
  fetchSheetLedger,
  SheetsApiError,
  TARGET_SPREADSHEET_ID,
} from '../../services/googleSheets';
import { fetchReconLinks } from '../../services/reconLinksSheets';
import {
  executeAddReconLinks,
  executeUnlinkReconLink,
  syncIncomeCategoryToReconLinks,
} from '../../services/reconCommits';
import { ReconLink } from '../../types/reconciliation';
import { AccountType } from '../../types/statement';
import {
  buildEffectiveReconLinks,
  computeBankAllocationMap,
  computeIncomeAllocationMap,
  incomeRecordKey,
} from '../../utils/reconAllocations';
import { BankLedgerEntry } from '../../utils/reconciler';
import { clearCachedToken, getAccessToken } from '../../services/firebaseAuth';
import {
  detectIncomeCsvMapping,
  generateManualIncomeId,
  processIncomeCsvs,
} from '../../utils/incomeProcessor';
import { GoogleSignInButton } from '../GoogleSignInButton';
import { IncomeLedgerGrid } from './IncomeLedgerGrid';
import { IncomeEntryModal } from './IncomeEntryModal';
import { IncomeConfirmModal } from './IncomeConfirmModal';
import { IncomeCsvMappingModal } from './IncomeCsvMappingModal';

interface IncomeModuleProps {
  needsAuth: boolean;
  isLoggingIn: boolean;
  onSignIn: () => void;
  onAuthExpired: () => void;
  onOpenReconcile?: () => void;
  refreshNonce?: number;
  externalStatusMessage?: string | null;
  onDismissExternalStatus?: () => void;
  onIncomeMutated?: () => Promise<void> | void;
}

const EMPTY_LOOKUPS: IncomeLookups = {
  categories: [],
  statuses: [],
  pujas: [],
  paymentModes: [],
  catSubcatMap: {},
};

function formatUsd(val: number): string {
  return val.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatDateRangeLabel(startIso: string, endIso: string): string {
  const fmt = (iso: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
    if (!m) return iso;
    const monthIdx = Number(m[2]) - 1;
    const month = MONTH_ABBR[monthIdx] ?? m[2];
    return `${month} ${Number(m[3])}, ${m[1]}`;
  };
  if (startIso === endIso) return fmt(startIso);
  return `${fmt(startIso)} – ${fmt(endIso)}`;
}

export const IncomeModule: React.FC<IncomeModuleProps> = ({
  needsAuth,
  isLoggingIn,
  onSignIn,
  onAuthExpired,
  onOpenReconcile,
  refreshNonce = 0,
  externalStatusMessage = null,
  onDismissExternalStatus,
  onIncomeMutated,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isFetchingRef = useRef(false);
  const prevRefreshNonceRef = useRef(refreshNonce);

  const [isLoadingSheet, setIsLoadingSheet] = useState(false);
  const [hasLoadedSheet, setHasLoadedSheet] = useState(false);
  const [sheetMeta, setSheetMeta] = useState<IncomeSheetMeta | null>(null);
  const [lookups, setLookups] = useState<IncomeLookups>(EMPTY_LOOKUPS);
  const [sheetRecords, setSheetRecords] = useState<IncomeRecord[]>([]);
  const [existingIds, setExistingIds] = useState<Set<string>>(new Set());

  // Uploaded CSV files (Option 1: Bulk Upload)
  const [uploadedFiles, setUploadedFiles] = useState<UploadedIncomeCsv[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [mappingFileId, setMappingFileId] = useState<string | null>(null);

  // Manual Entry / Edit Modal (Option 2 + Edit Existing)
  const [entryModalMode, setEntryModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingRecord, setEditingRecord] = useState<IncomeRecord | null>(null);
  const [draftManualId, setDraftManualId] = useState('');

  // Multi-link Reconciliation state (Recon_Links + Bank Ledger partner picker)
  const [reconLinks, setReconLinks] = useState<ReconLink[]>([]);
  const [bankEntries, setBankEntries] = useState<BankLedgerEntry[]>([]);
  const [isLoadingPartnerBank, setIsLoadingPartnerBank] = useState(false);
  const [isMutatingLink, setIsMutatingLink] = useState(false);

  // Confirmation modal for any Sheet write
  const [pendingAction, setPendingAction] = useState<IncomeMutationAction | null>(null);
  const [isWritingSheet, setIsWritingSheet] = useState(false);
  const [updatingIsReconRow, setUpdatingIsReconRow] = useState<number | null>(null);

  // Filters & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [pujaFilter, setPujaFilter] = useState('all');
  const [originFilter, setOriginFilter] = useState<
    'all' | 'sheet' | 'staged' | 'unrecon' | 'recon'
  >('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Feedback banners
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadWorkspace = useCallback(
    async (explicitToken?: string) => {
      if (isFetchingRef.current) return;
      const token = explicitToken ?? (await getAccessToken());
      if (!token) {
        onAuthExpired();
        return;
      }

      isFetchingRef.current = true;
      setIsLoadingSheet(true);
      setErrorMsg(null);
      try {
        const [ws, loadedLinks, pujaBank, regularBank] = await Promise.all([
          fetchIncomeWorkspace(token, INCOME_SPREADSHEET_ID),
          fetchReconLinks(token, TARGET_SPREADSHEET_ID).catch(() => null),
          fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Puja').catch(() => null),
          fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Regular').catch(() => null),
        ]);
        setSheetMeta(ws.meta);
        setLookups(ws.lookups);
        setSheetRecords(ws.records);
        setExistingIds(ws.existingIds);
        setReconLinks(loadedLinks?.links ?? []);
        const combinedBanks: BankLedgerEntry[] = [
          ...(pujaBank?.transactions ?? []).map((tx) => ({ tab: 'Puja' as AccountType, tx })),
          ...(regularBank?.transactions ?? []).map((tx) => ({
            tab: 'Regular' as AccountType,
            tx,
          })),
        ];
        setBankEntries(combinedBanks);
        setHasLoadedSheet(true);
      } catch (err) {
        if (err instanceof SheetsApiError && (err.status === 401 || err.status === 403)) {
          clearCachedToken();
          onAuthExpired();
          setErrorMsg(
            'Your Google session expired or lacks access to the Income_Ledger sheet. Please sign in again.'
          );
        } else {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Failed to load Income_Ledger from Google Sheets.'
          );
        }
      } finally {
        isFetchingRef.current = false;
        setIsLoadingSheet(false);
      }
    },
    [onAuthExpired]
  );

  // Auto-load sheet data when authenticated
  useEffect(() => {
    if (!needsAuth && !hasLoadedSheet) {
      void loadWorkspace();
    } else if (needsAuth) {
      setHasLoadedSheet(false);
      setSheetRecords([]);
      setExistingIds(new Set());
      setSheetMeta(null);
      setReconLinks([]);
      setBankEntries([]);
    }
  }, [needsAuth, hasLoadedSheet, loadWorkspace]);

  // Reload Income_Ledger when parent signals reconciliation updates
  useEffect(() => {
    if (refreshNonce !== prevRefreshNonceRef.current) {
      prevRefreshNonceRef.current = refreshNonce;
      if (!needsAuth) {
        void loadWorkspace();
      }
    }
  }, [refreshNonce, needsAuth, loadWorkspace]);

  // Process staged CSV files against existing sheet IDs
  const { stagedRecords, summary: batchSummary } = useMemo(
    () => processIncomeCsvs(uploadedFiles, existingIds, lookups),
    [uploadedFiles, existingIds, lookups]
  );

  const effectiveReconLinks = useMemo(
    () => buildEffectiveReconLinks(reconLinks, bankEntries, [], sheetRecords),
    [reconLinks, bankEntries, sheetRecords]
  );

  const incomeAllocMap = useMemo(
    () => computeIncomeAllocationMap(sheetRecords, effectiveReconLinks),
    [sheetRecords, effectiveReconLinks]
  );

  const bankAllocMap = useMemo(
    () => computeBankAllocationMap(bankEntries, effectiveReconLinks),
    [bankEntries, effectiveReconLinks]
  );

  // Combined records: staged CSV rows at top + live sheet rows sorted newest-first
  const combinedRecords = useMemo(() => {
    const sortedSheet = [...sheetRecords].sort((a, b) => b.date.localeCompare(a.date));
    return [...stagedRecords, ...sortedSheet];
  }, [stagedRecords, sheetRecords]);

  // Full-ledger min/max ISO date bounds
  const ledgerDateBounds = useMemo(() => {
    let minDate = '';
    let maxDate = '';
    for (const r of combinedRecords) {
      const d = r.date.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
    return { minDate, maxDate };
  }, [combinedRecords]);

  // Records scoped by Time Period
  const dateScopedRecords = useMemo(() => {
    if (!startDate && !endDate) return combinedRecords;
    return combinedRecords.filter((r) => {
      if (startDate && (!r.date || r.date < startDate)) return false;
      if (endDate && (!r.date || r.date > endDate)) return false;
      return true;
    });
  }, [combinedRecords, startDate, endDate]);

  const effectiveIsReconFor = useCallback(
    (r: IncomeRecord): 'Yes' | 'No' => {
      const alloc = incomeAllocMap.get(incomeRecordKey(r));
      if (alloc && alloc.links.length > 0) {
        return alloc.derivedIsRecon;
      }
      return r.isRecon === 'Yes' || r.reconSourceId.trim() !== '' ? 'Yes' : 'No';
    },
    [incomeAllocMap]
  );

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dateScopedRecords.filter((r) => {
      if (originFilter === 'sheet' && r.sourceOrigin !== 'sheet') return false;
      if (originFilter === 'staged' && r.sourceOrigin !== 'csv') return false;
      if (originFilter === 'unrecon') {
        if (r.sourceOrigin !== 'sheet' || effectiveIsReconFor(r) === 'Yes') return false;
      }
      if (originFilter === 'recon') {
        if (r.sourceOrigin !== 'sheet' || effectiveIsReconFor(r) !== 'Yes') return false;
      }
      if (categoryFilter !== 'all' && r.category.toLowerCase() !== categoryFilter.toLowerCase()) {
        return false;
      }
      if (statusFilter !== 'all' && r.status.toLowerCase() !== statusFilter.toLowerCase()) {
        return false;
      }
      if (pujaFilter !== 'all' && r.puja.toLowerCase() !== pujaFilter.toLowerCase()) {
        return false;
      }
      if (q) {
        const hay =
          `${r.incId} ${r.date} ${r.category} ${r.subCategory} ${r.description} ${r.status} ${r.puja} ${r.paymentMode} ${r.reconSource} ${r.reconSourceId} ${r.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    dateScopedRecords,
    originFilter,
    categoryFilter,
    statusFilter,
    pujaFilter,
    searchQuery,
    effectiveIsReconFor,
  ]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, categoryFilter, statusFilter, pujaFilter, originFilter, startDate, endDate]);

  // KPI metrics (scoped by selected Time Period, saved sheet records)
  const kpiStats = useMemo(() => {
    const sheetScoped = dateScopedRecords.filter((r) => r.sourceOrigin === 'sheet');
    const totalAmount = sheetScoped.reduce((sum, r) => sum + r.amount, 0);
    const byStatus = new Map<string, { label: string; count: number; amount: number }>();

    let unreconCount = 0;
    let unreconAmount = 0;
    for (const r of sheetScoped) {
      const statusLabel = r.status.trim() || 'Unspecified';
      const key = statusLabel.toLowerCase();
      const existing = byStatus.get(key) ?? { label: statusLabel, count: 0, amount: 0 };
      existing.count += 1;
      existing.amount += r.amount;
      byStatus.set(key, existing);

      const alloc = incomeAllocMap.get(incomeRecordKey(r));
      const isReconYes =
        alloc && alloc.links.length > 0
          ? alloc.derivedIsRecon === 'Yes'
          : r.isRecon === 'Yes' || r.reconSourceId.trim() !== '';
      if (!isReconYes) {
        unreconCount++;
        unreconAmount += alloc && alloc.links.length > 0 ? alloc.remainingAmount : r.amount;
      }
    }

    const statusSummaries = Array.from(byStatus.values()).sort((a, b) => b.amount - a.amount);

    return {
      savedCount: sheetScoped.length,
      totalAmount,
      unreconCount,
      unreconAmount,
      statusSummaries,
      stagedCount: stagedRecords.length,
    };
  }, [dateScopedRecords, stagedRecords, incomeAllocMap]);

  // Category-level summary (scoped by selected Time Period, saved sheet rows)
  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, { category: string; count: number; total: number }>();
    for (const r of dateScopedRecords) {
      if (r.sourceOrigin !== 'sheet') continue;
      const cat = r.category.trim() || 'Uncategorized';
      const key = cat.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.total += r.amount;
      } else {
        map.set(key, { category: cat, count: 1, total: r.amount });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [dateScopedRecords]);

  // Unreconciled Income grouped by Category (scoped by selected Time Period, saved sheet rows)
  const unreconBreakdown = useMemo(() => {
    const map = new Map<string, { category: string; count: number; total: number }>();
    let totalCount = 0;
    let totalAmount = 0;

    for (const r of dateScopedRecords) {
      if (r.sourceOrigin !== 'sheet') continue;
      const alloc = incomeAllocMap.get(incomeRecordKey(r));
      const isReconYes =
        alloc && alloc.links.length > 0
          ? alloc.derivedIsRecon === 'Yes'
          : r.isRecon === 'Yes' || r.reconSourceId.trim() !== '';
      if (isReconYes) continue;

      const amt = alloc && alloc.links.length > 0 ? alloc.remainingAmount : r.amount;
      totalCount += 1;
      totalAmount += amt;

      const cat = r.category.trim() || 'Uncategorized';
      const key = cat.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.total += amt;
      } else {
        map.set(key, { category: cat, count: 1, total: amt });
      }
    }

    return {
      totalCount,
      totalAmount,
      categories: Array.from(map.values()).sort((a, b) => b.total - a.total),
    };
  }, [dateScopedRecords, incomeAllocMap]);

  const handleExportCategoryBreakdownCsv = () => {
    if (categoryBreakdown.length === 0) return;
    const rows: Array<Array<unknown>> = categoryBreakdown.map((item) => [
      item.category,
      item.count,
      item.total.toFixed(2),
    ]);
    rows.push([
      `Total (${categoryBreakdown.length} categories)`,
      kpiStats.savedCount,
      kpiStats.totalAmount.toFixed(2),
    ]);
    downloadCsvFile('income-ledger-summary-by-category.csv', ['Category', 'Items', 'Total (USD)'], rows);
  };

  const handleExportUnreconBreakdownCsv = () => {
    if (unreconBreakdown.categories.length === 0) return;
    const rows: Array<Array<unknown>> = unreconBreakdown.categories.map((item) => [
      item.category,
      item.count,
      item.total.toFixed(2),
    ]);
    rows.push([
      `Total (${unreconBreakdown.categories.length} categories)`,
      unreconBreakdown.totalCount,
      unreconBreakdown.totalAmount.toFixed(2),
    ]);
    downloadCsvFile(
      'income-ledger-unreconciled-by-category.csv',
      ['Category', 'Unreconciled Items', 'Total (USD)'],
      rows
    );
  };

  const handleExportFilteredLedgerCsv = () => {
    if (filteredRecords.length === 0) return;
    const headers = [
      'Inc_ID',
      'Date',
      'Amount',
      'Category',
      'Sub Category',
      'Description',
      'Status',
      'Puja',
      'Payment Mode',
      'Recon Source',
      'Recon Source_ID',
      'Is_Recon',
      'Notes',
    ];
    const rows = filteredRecords.map((r) => [
      r.incId,
      r.date,
      r.amount.toFixed(2),
      r.category,
      r.subCategory,
      r.description,
      r.status,
      r.puja,
      r.paymentMode,
      r.reconSource,
      r.reconSourceId,
      effectiveIsReconFor(r),
      r.notes,
    ]);
    downloadCsvFile('income-ledger-export.csv', headers, rows);
  };

  // Distinct dropdown options for filter bar
  const filterCategories = useMemo(() => {
    const set = new Set<string>([
      ...lookups.categories,
      ...combinedRecords.map((r) => r.category).filter(Boolean),
    ]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lookups.categories, combinedRecords]);

  const filterStatuses = useMemo(() => {
    const set = new Set<string>([
      ...lookups.statuses,
      ...combinedRecords.map((r) => r.status).filter(Boolean),
    ]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lookups.statuses, combinedRecords]);

  const filterPujas = useMemo(() => {
    const set = new Set<string>([
      ...lookups.pujas,
      ...combinedRecords.map((r) => r.puja).filter(Boolean),
    ]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lookups.pujas, combinedRecords]);

  // CSV Upload handler (Option 1)
  const parseCsvFiles = async (fileList: FileList | File[]) => {
    setErrorMsg(null);
    setStatusMsg(null);
    const files = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.csv'));
    if (files.length === 0) {
      setErrorMsg('Please select one or more .csv Income files.');
      return;
    }

    const parsed: UploadedIncomeCsv[] = [];
    for (const file of files) {
      try {
        const text = await file.text();
        const { headers: rawHeaders, rows } = parseCsvText(text);
        const headers = rawHeaders.filter((h) => h && h.trim() !== '');
        if (headers.length === 0) {
          setErrorMsg(`File "${file.name}" has no valid CSV headers.`);
          continue;
        }
        const { mapping, status } = detectIncomeCsvMapping(headers);
        parsed.push({
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          headers,
          rows,
          mapping,
          mappingStatus: status,
        });
      } catch {
        setErrorMsg(`Failed to read CSV file "${file.name}".`);
      }
    }

    if (parsed.length > 0) {
      setUploadedFiles((prev) => [...prev, ...parsed]);
      const needsMapping = parsed.find((f) => f.mappingStatus === 'needs-mapping');
      if (needsMapping) {
        setMappingFileId(needsMapping.id);
      }
    }
  };

  const handleSaveCsvMapping = (fileId: string, mapping: IncomeCsvColumnMapping) => {
    setUploadedFiles((prev) =>
      prev.map((f) =>
        f.id === fileId
          ? {
              ...f,
              mapping,
              mappingStatus:
                mapping.dateCol &&
                mapping.amountCol &&
                mapping.categoryCol &&
                mapping.descriptionCol
                  ? 'ready'
                  : 'needs-mapping',
            }
          : f
      )
    );
    setMappingFileId(null);
  };

  const handleRemoveUploadedFile = (fileId: string) => {
    setUploadedFiles((prev) => prev.filter((f) => f.id !== fileId));
  };

  // Trigger Manual Create Modal (Option 2)
  const handleOpenManualCreate = () => {
    const allIds = new Set<string>([
      ...existingIds,
      ...stagedRecords.map((r) => r.incId.toLowerCase()),
    ]);
    setDraftManualId(generateManualIncomeId(allIds));
    setEditingRecord(null);
    setEntryModalMode('create');
  };

  // Trigger Edit Existing Modal
  const handleOpenEdit = async (record: IncomeRecord) => {
    setEditingRecord(record);
    setEntryModalMode('edit');
    if (!record.sheetRowNumber) return;
    const token = await getAccessToken();
    if (!token) return;
    setIsLoadingPartnerBank(true);
    try {
      const [pujaBank, regularBank, loadedLinks] = await Promise.all([
        fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Puja').catch(() => null),
        fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Regular').catch(() => null),
        fetchReconLinks(token, TARGET_SPREADSHEET_ID).catch(() => null),
      ]);
      const combinedBanks: BankLedgerEntry[] = [
        ...(pujaBank?.transactions ?? []).map((tx) => ({ tab: 'Puja' as AccountType, tx })),
        ...(regularBank?.transactions ?? []).map((tx) => ({
          tab: 'Regular' as AccountType,
          tx,
        })),
      ];
      setBankEntries(combinedBanks);
      if (loadedLinks) {
        setReconLinks(loadedLinks.links);
      }
    } finally {
      setIsLoadingPartnerBank(false);
    }
  };

  const handleAddBankLinkToIncome = async (
    income: IncomeRecord,
    bankEntry: BankLedgerEntry,
    allocatedAmount: number,
    linkNotes: string
  ) => {
    const token = await getAccessToken();
    if (!token) {
      onAuthExpired();
      throw new Error('Google session expired. Please sign in again.');
    }

    setIsMutatingLink(true);
    try {
      const res = await executeAddReconLinks(token, [
        {
          bankTab: bankEntry.tab,
          bankUniqueId: bankEntry.tx.uniqueId,
          targetType: 'Income',
          targetId: income.incId,
          allocatedAmount,
          category: income.category.trim(),
          linkMode: 'Manual',
          notes: linkNotes,
        },
      ]);
      setReconLinks(res.reconLinks);
      setBankEntries([
        ...res.bankLedgers.Puja.transactions.map((tx) => ({ tab: 'Puja' as AccountType, tx })),
        ...res.bankLedgers.Regular.transactions.map((tx) => ({
          tab: 'Regular' as AccountType,
          tx,
        })),
      ]);
      if (res.incomeWorkspace) {
        setSheetMeta(res.incomeWorkspace.meta);
        setLookups(res.incomeWorkspace.lookups);
        setSheetRecords(res.incomeWorkspace.records);
        setExistingIds(res.incomeWorkspace.existingIds);
        const refreshed = res.incomeWorkspace.records.find(
          (r) => r.incId.toLowerCase() === income.incId.toLowerCase()
        );
        if (refreshed) setEditingRecord(refreshed);
      }
      setStatusMsg(
        `Linked Income ${income.incId} ↔ ${bankEntry.tab} Bank ${bankEntry.tx.uniqueId} (${formatUsd(allocatedAmount)}) in Recon_Links.`
      );
      if (onIncomeMutated) void onIncomeMutated();
    } finally {
      setIsMutatingLink(false);
    }
  };

  const handleUnlinkBankFromIncome = async (income: IncomeRecord, link: ReconLink) => {
    const token = await getAccessToken();
    if (!token) {
      onAuthExpired();
      throw new Error('Google session expired. Please sign in again.');
    }

    setIsMutatingLink(true);
    try {
      const res = await executeUnlinkReconLink(token, {
        bankUniqueId: link.bankUniqueId,
        targetType: link.targetType,
        targetId: link.targetId || income.incId,
      });
      setReconLinks(res.reconLinks);
      setBankEntries([
        ...res.bankLedgers.Puja.transactions.map((tx) => ({ tab: 'Puja' as AccountType, tx })),
        ...res.bankLedgers.Regular.transactions.map((tx) => ({
          tab: 'Regular' as AccountType,
          tx,
        })),
      ]);
      if (res.incomeWorkspace) {
        setSheetMeta(res.incomeWorkspace.meta);
        setLookups(res.incomeWorkspace.lookups);
        setSheetRecords(res.incomeWorkspace.records);
        setExistingIds(res.incomeWorkspace.existingIds);
        const refreshed = res.incomeWorkspace.records.find(
          (r) => r.incId.toLowerCase() === income.incId.toLowerCase()
        );
        if (refreshed) setEditingRecord(refreshed);
      }
      setStatusMsg(
        `Unlinked ${link.bankUniqueId} ↔ ${income.incId} and updated reconciliation status.`
      );
      if (onIncomeMutated) void onIncomeMutated();
    } finally {
      setIsMutatingLink(false);
    }
  };

  // Inline Is_Recon toggle for unlinked saved Income_Ledger rows
  const handleToggleIsRecon = async (record: IncomeRecord, nextValue: 'Yes' | 'No') => {
    if (!sheetMeta || !record.sheetRowNumber) return;
    const alloc = incomeAllocMap.get(incomeRecordKey(record));
    if (
      (alloc && alloc.links.length > 0) ||
      record.reconSourceId.trim() !== ''
    ) {
      return;
    }

    const token = await getAccessToken();
    if (!token) {
      onAuthExpired();
      setErrorMsg('Google session expired. Please sign in again.');
      return;
    }

    setUpdatingIsReconRow(record.sheetRowNumber);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await updateIncomeIsRecon(token, sheetMeta, record.sheetRowNumber, nextValue);
      setSheetMeta((prev) => (prev ? { ...prev, hasIsReconHeader: true } : prev));
      setSheetRecords((prev) =>
        prev.map((r) =>
          r.sheetRowNumber === record.sheetRowNumber ? { ...r, isRecon: nextValue } : r
        )
      );
      setStatusMsg(`Updated Is_Recon to "${nextValue}" for ${record.incId}.`);
    } catch (err) {
      if (err instanceof SheetsApiError && (err.status === 401 || err.status === 403)) {
        clearCachedToken();
        onAuthExpired();
        setErrorMsg('Google session expired while updating Is_Recon. Please sign in again.');
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Failed to update Is_Recon in Income_Ledger.'
        );
      }
    } finally {
      setUpdatingIsReconRow(null);
    }
  };

  // Entry modal submitted -> route to explicit Confirmation Modal
  const handleEntryModalSubmit = (record: IncomeRecord) => {
    if (entryModalMode === 'edit' && editingRecord) {
      setPendingAction({
        kind: 'edit-update',
        original: editingRecord,
        updated: record,
      });
    } else {
      setPendingAction({
        kind: 'manual-create',
        record,
      });
    }
    setEntryModalMode(null);
  };

  // Bulk sync button -> route to explicit Confirmation Modal
  const handleStartBulkSync = () => {
    const unmapped = uploadedFiles.find((f) => f.mappingStatus === 'needs-mapping');
    if (unmapped) {
      setMappingFileId(unmapped.id);
      setErrorMsg(`Please map columns for "${unmapped.fileName}" before syncing.`);
      return;
    }
    if (stagedRecords.length === 0) {
      setErrorMsg('No new income records are ready to sync.');
      return;
    }
    setPendingAction({
      kind: 'bulk-append',
      records: stagedRecords,
      summary: batchSummary,
    });
  };

  // Execute confirmed Google Sheets write
  const handleConfirmMutation = async () => {
    if (!pendingAction || !sheetMeta) return;
    const token = await getAccessToken();
    if (!token) {
      onAuthExpired();
      setPendingAction(null);
      setErrorMsg('Google session expired. Please sign in again.');
      return;
    }

    setIsWritingSheet(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      if (pendingAction.kind === 'bulk-append') {
        const res = await appendIncomeRecords(token, sheetMeta, pendingAction.records);
        setUploadedFiles([]);
        setStatusMsg(
          `Appended ${res.appendedCount} new income record${res.appendedCount === 1 ? '' : 's'} to ${sheetMeta.ledgerTabName}.`
        );
      } else if (pendingAction.kind === 'manual-create') {
        await appendIncomeRecords(token, sheetMeta, [pendingAction.record]);
        setStatusMsg(
          `Added manual income record ${pendingAction.record.incId} to ${sheetMeta.ledgerTabName}.`
        );
      } else if (pendingAction.kind === 'edit-update') {
        await updateIncomeRecord(token, sheetMeta, pendingAction.updated);
        if (
          pendingAction.original.category.trim() !== pendingAction.updated.category.trim()
        ) {
          await syncIncomeCategoryToReconLinks(
            token,
            pendingAction.updated.incId,
            pendingAction.updated.category
          ).catch(() => 0);
        }
        setStatusMsg(
          `Updated income record ${pendingAction.updated.incId} (Row #${pendingAction.updated.sheetRowNumber}) in ${sheetMeta.ledgerTabName}.`
        );
      }

      setPendingAction(null);
      await loadWorkspace(token);
      if (onIncomeMutated) {
        void onIncomeMutated();
      }
    } catch (err) {
      if (err instanceof SheetsApiError && (err.status === 401 || err.status === 403)) {
        clearCachedToken();
        onAuthExpired();
        setErrorMsg('Google session expired while writing to Income_Ledger. Please sign in again.');
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Failed to write changes to Income_Ledger.'
        );
      }
    } finally {
      setIsWritingSheet(false);
    }
  };

  const activeMappingFile = uploadedFiles.find((f) => f.id === mappingFileId) ?? null;

  return (
    <div className="flex flex-1 flex-col lg:flex-row">
      {/* Left Sidebar: Bulk CSV Upload + Manual Entry + Sheet Info */}
      <aside className="w-full shrink-0 border-b border-slate-200 bg-white p-5 lg:w-[295px] lg:border-r lg:border-b-0">
        <div className="space-y-6">
          {/* 01. Target Sheet Info */}
          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold tracking-tight text-slate-900">
                01. Target Income Ledger
              </h2>
              <a
                href={`https://docs.google.com/spreadsheets/d/${INCOME_SPREADSHEET_ID}/edit`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-900"
              >
                Open
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
            <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
              <div className="font-medium text-slate-900">
                {sheetMeta?.spreadsheetTitle || 'Income_Ledger'}
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                <span>Tab: {sheetMeta?.ledgerTabName || 'Income_Ledger'}</span>
                <span className="font-mono tabular-nums">{sheetRecords.length} rows</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                LookUp: {lookups.categories.length} cat · {lookups.statuses.length} status ·{' '}
                {lookups.pujas.length} puja
              </div>
            </div>
          </section>

          {/* 02. Option 1: Bulk Upload CSV */}
          <section>
            <h2 className="text-xs font-semibold tracking-tight text-slate-900">
              02. Bulk Upload Income CSV
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Imports all valid income rows and deduplicates against Income_Ledger by{' '}
              <span className="font-mono">Inc_ID</span>.
            </p>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) {
                  void parseCsvFiles(e.dataTransfer.files);
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`mt-2.5 flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-4 py-6 text-center transition-colors ${
                isDragging
                  ? 'border-teal-700 bg-teal-50/60'
                  : 'border-slate-300 bg-slate-50/70 hover:border-slate-400 hover:bg-slate-50'
              }`}
            >
              <Upload className="h-5 w-5 text-slate-500" aria-hidden="true" />
              <span className="mt-2 text-xs font-medium text-slate-800">
                Drop Income CSV files here
              </span>
              <span className="mt-0.5 text-[11px] text-slate-500">or click to browse</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void parseCsvFiles(e.target.files);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            {uploadedFiles.length > 0 && (
              <ul className="mt-3 space-y-2">
                {uploadedFiles.map((file) => (
                  <li
                    key={file.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-slate-800" title={file.fileName}>
                        {file.fileName}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {file.rows.length} rows ·{' '}
                        {file.mappingStatus === 'ready' ? (
                          <span className="text-emerald-700">Mapped</span>
                        ) : (
                          <span className="text-amber-700">Needs mapping</span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setMappingFileId(file.id)}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        title="Edit column mapping"
                        aria-label={`Map columns for ${file.fileName}`}
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveUploadedFile(file.id)}
                        className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700"
                        title="Remove file"
                        aria-label={`Remove ${file.fileName}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {uploadedFiles.length > 0 && (
              <>
                {(batchSummary.invalidRows > 0 ||
                  batchSummary.alreadyInSheet > 0 ||
                  batchSummary.duplicateInCsv > 0) && (
                  <div className="mt-2.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                    {batchSummary.invalidRows > 0 && (
                      <div>
                        {batchSummary.invalidRows} row
                        {batchSummary.invalidRows === 1 ? '' : 's'} skipped (missing or invalid
                        Date/Amount).
                      </div>
                    )}
                    {batchSummary.alreadyInSheet > 0 && (
                      <div>
                        {batchSummary.alreadyInSheet} already in Income_Ledger (deduplicated by
                        Inc_ID).
                      </div>
                    )}
                    {batchSummary.duplicateInCsv > 0 && (
                      <div>
                        {batchSummary.duplicateInCsv} duplicate row
                        {batchSummary.duplicateInCsv === 1 ? '' : 's'} within uploaded CSV.
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleStartBulkSync}
                  disabled={needsAuth || !hasLoadedSheet || stagedRecords.length === 0}
                  className="mt-3 w-full rounded-md bg-teal-700 px-3 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Sync {stagedRecords.length} Staged Row{stagedRecords.length === 1 ? '' : 's'} to
                  Sheet
                </button>
              </>
            )}
          </section>

          {/* 03. Option 2: Manual Entry */}
          <section className="border-t border-slate-200 pt-5">
            <h2 className="text-xs font-semibold tracking-tight text-slate-900">
              03. Manual Income Entry
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Add a single record with auto-generated <span className="font-mono">Inc_ID</span> and
              dynamic CatSubcat dropdowns.
            </p>
            <button
              type="button"
              onClick={handleOpenManualCreate}
              disabled={needsAuth || !hasLoadedSheet}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
              Add Income Manually
            </button>
          </section>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="min-w-0 flex-1 space-y-5 p-6">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-semibold text-slate-900">
              Income Ledger
            </h1>
            <p className="mt-0.5 text-xs text-slate-500">
              Synced with Google Sheet{' '}
              <span className="font-mono text-slate-700">
                {sheetMeta?.ledgerTabName || 'Income_Ledger'}
              </span>
              . Click Edit on any saved row to update fields (Inc_ID is read-only).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {needsAuth ? (
              <GoogleSignInButton
                onClick={onSignIn}
                isLoading={isLoggingIn}
                label="Sign in to Load Ledger"
              />
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void loadWorkspace()}
                  disabled={isLoadingSheet}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isLoadingSheet ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Refresh Sheet
                </button>
                {onOpenReconcile && (
                  <button
                    type="button"
                    onClick={onOpenReconcile}
                    disabled={!hasLoadedSheet}
                    className="inline-flex items-center gap-1.5 rounded-md border border-teal-700 bg-white px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                    Reconcile with Bank Ledger
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenManualCreate}
                  disabled={!hasLoadedSheet}
                  className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Income
                </button>
              </>
            )}
          </div>
        </div>

        {/* Auth Prompt Banner */}
        {needsAuth && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white px-5 py-4">
            <div className="flex items-start gap-3">
              <FileSpreadsheet className="mt-0.5 h-5 w-5 text-teal-700" aria-hidden="true" />
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Connect Google Sheets to manage Income_Ledger
                </div>
                <p className="mt-0.5 text-xs text-slate-600">
                  Sign in with Google to load existing records, LookUp dropdowns, and CatSubcat
                  mappings from your Income_Ledger spreadsheet.
                </p>
              </div>
            </div>
            <GoogleSignInButton
              onClick={onSignIn}
              isLoading={isLoggingIn}
              label="Sign in with Google"
            />
          </div>
        )}

        {/* Status / Error Banners */}
        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {statusMsg && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            <span>{statusMsg}</span>
          </div>
        )}

        {externalStatusMessage && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-md border border-teal-200 bg-teal-50 px-4 py-3 text-xs text-teal-900"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
              <span>{externalStatusMessage}</span>
            </div>
            {onDismissExternalStatus && (
              <button
                type="button"
                onClick={onDismissExternalStatus}
                className="text-xs font-medium text-teal-800 hover:underline whitespace-nowrap"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {/* Time Period Selection Bar (scopes KPI cards, Summary by Category, Unreconciled Income & table) */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-800">Time Period</span>
            <span className="text-xs text-slate-500">
              {startDate || endDate
                ? formatDateRangeLabel(
                    startDate || ledgerDateBounds.minDate || 'Start',
                    endDate || ledgerDateBounds.maxDate || 'End'
                  )
                : ledgerDateBounds.minDate && ledgerDateBounds.maxDate
                  ? `All Time (${formatDateRangeLabel(ledgerDateBounds.minDate, ledgerDateBounds.maxDate)})`
                  : 'All Time'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <span>From</span>
              <input
                type="date"
                aria-label="Time Period Start Date"
                value={startDate}
                min={ledgerDateBounds.minDate || undefined}
                max={endDate || ledgerDateBounds.maxDate || undefined}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-teal-700 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <span>To</span>
              <input
                type="date"
                aria-label="Time Period End Date"
                value={endDate}
                min={startDate || ledgerDateBounds.minDate || undefined}
                max={ledgerDateBounds.maxDate || undefined}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-teal-700 focus:outline-none"
              />
            </label>
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                }}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                All Time
              </button>
            )}
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-4 py-3.5">
            <div className="text-xs text-slate-500">Total Income</div>
            <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
              {formatUsd(kpiStats.totalAmount)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {kpiStats.savedCount} saved item{kpiStats.savedCount === 1 ? '' : 's'}
            </div>
          </div>
          <div className="px-4 py-3.5">
            <div className="text-xs text-slate-500">Un-Recon Income</div>
            <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
              {formatUsd(kpiStats.unreconAmount)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {kpiStats.unreconCount} item{kpiStats.unreconCount === 1 ? '' : 's'}
            </div>
          </div>
          <div className="px-4 py-3.5">
            <div className="text-xs text-slate-500">
              {kpiStats.statusSummaries[0]
                ? `${kpiStats.statusSummaries[0].label} Total`
                : 'Primary Status'}
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-teal-700 tabular-nums">
              {formatUsd(kpiStats.statusSummaries[0]?.amount ?? 0)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {kpiStats.statusSummaries[0]?.count ?? 0} item
              {(kpiStats.statusSummaries[0]?.count ?? 0) === 1 ? '' : 's'}
            </div>
          </div>
          <div className="px-4 py-3.5">
            <div className="text-xs text-slate-500">Staged CSV Ready</div>
            <div className="mt-1 font-mono text-lg font-semibold text-teal-700 tabular-nums">
              {kpiStats.stagedCount.toLocaleString()}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {batchSummary.alreadyInSheet + batchSummary.duplicateInCsv} duplicates skipped
            </div>
          </div>
        </div>

        {/* Summary by Category & Unreconciled Income side-by-side */}
        {hasLoadedSheet && (categoryBreakdown.length > 0 || unreconBreakdown.totalCount > 0) && (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {/* Summary by Category */}
            {categoryBreakdown.length > 0 && (
              <section className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-xs font-semibold tracking-tight text-slate-900">
                      Summary by Category
                    </h2>
                    <span className="text-[11px] text-slate-500">
                      ({categoryBreakdown.length}{' '}
                      {categoryBreakdown.length === 1 ? 'category' : 'categories'})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportCategoryBreakdownCsv}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Export CSV
                    </button>
                    {categoryFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setCategoryFilter('all')}
                        className="text-[11px] font-medium text-teal-700 hover:text-teal-900"
                      >
                        Clear filter
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {categoryBreakdown.map((item) => {
                    const isActive =
                      categoryFilter !== 'all' &&
                      categoryFilter.toLowerCase() === item.category.toLowerCase();
                    return (
                      <button
                        key={item.category}
                        type="button"
                        onClick={() =>
                          setCategoryFilter(isActive ? 'all' : item.category)
                        }
                        className={`rounded-md border px-3 py-2 text-left transition-colors ${
                          isActive
                            ? 'border-teal-700 bg-teal-50/70'
                            : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div
                          className="truncate text-[11px] font-medium text-slate-700"
                          title={item.category}
                        >
                          {item.category}
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                          {formatUsd(item.total)}
                        </div>
                        <div className="text-[10px] text-slate-500 tabular-nums">
                          {item.count} item{item.count === 1 ? '' : 's'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Unreconciled Income Summary */}
            <section className="rounded-lg border border-slate-200 bg-white px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold tracking-tight text-slate-900">
                    Unreconciled Income
                  </h2>
                  <span className="font-mono text-[11px] text-amber-700 tabular-nums">
                    {formatUsd(unreconBreakdown.totalAmount)} ({unreconBreakdown.totalCount})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {unreconBreakdown.categories.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportUnreconBreakdownCsv}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Export CSV
                    </button>
                  )}
                  {originFilter === 'unrecon' && (
                    <button
                      type="button"
                      onClick={() => {
                        setOriginFilter('all');
                        setCategoryFilter('all');
                      }}
                      className="text-[11px] font-medium text-teal-700 hover:text-teal-900"
                    >
                      Clear filter
                    </button>
                  )}
                </div>
              </div>

              {unreconBreakdown.categories.length === 0 ? (
                <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50/70 px-3.5 py-3 text-xs text-emerald-800">
                  All saved income items in this period are reconciled with Bank_Ledger.
                </div>
              ) : (
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {unreconBreakdown.categories.map((item) => {
                    const isActive =
                      originFilter === 'unrecon' &&
                      categoryFilter !== 'all' &&
                      categoryFilter.toLowerCase() === item.category.toLowerCase();
                    return (
                      <button
                        key={item.category}
                        type="button"
                        onClick={() => {
                          if (isActive) {
                            setOriginFilter('all');
                            setCategoryFilter('all');
                          } else {
                            setOriginFilter('unrecon');
                            setCategoryFilter(item.category);
                          }
                        }}
                        className={`rounded-md border px-3 py-2 text-left transition-colors ${
                          isActive
                            ? 'border-amber-600 bg-amber-50'
                            : 'border-slate-200 bg-slate-50/60 hover:border-amber-300 hover:bg-amber-50/40'
                        }`}
                      >
                        <div
                          className="truncate text-[11px] font-medium text-slate-700"
                          title={item.category}
                        >
                          {item.category}
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-semibold text-amber-700 tabular-nums">
                          {formatUsd(item.total)}
                        </div>
                        <div className="text-[10px] text-slate-500 tabular-nums">
                          {item.count} unrecon
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* CSV Pipeline Metrics Strip (shown when files are uploaded) */}
        {uploadedFiles.length > 0 && (
          <div className="rounded-md border border-teal-200 bg-teal-50/50 px-4 py-3 text-xs text-slate-700">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-teal-900">
                Bulk CSV Upload Staging Summary
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums">
                <span>Raw rows: {batchSummary.totalRawRows}</span>
                <span>Invalid skipped: {batchSummary.invalidRows}</span>
                <span>In-CSV dups: {batchSummary.duplicateInCsv}</span>
                <span>Already in sheet: {batchSummary.alreadyInSheet}</span>
                {batchSummary.generatedIdsCount > 0 && (
                  <span>Auto IDs: {batchSummary.generatedIdsCount}</span>
                )}
                <span className="font-semibold text-teal-800">
                  Ready to append: {batchSummary.readyToAppend}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Inc_ID, description, category, notes..."
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter by Category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
            >
              <option value="all">All Categories</option>
              {filterCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
            >
              <option value="all">All Statuses</option>
              {filterStatuses.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            {filterPujas.length > 0 && (
              <select
                aria-label="Filter by Puja"
                value={pujaFilter}
                onChange={(e) => setPujaFilter(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
              >
                <option value="all">All Pujas</option>
                {filterPujas.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter by Record View"
              value={originFilter}
              onChange={(e) =>
                setOriginFilter(
                  e.target.value as 'all' | 'sheet' | 'staged' | 'unrecon' | 'recon'
                )
              }
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
            >
              <option value="all">All Rows ({dateScopedRecords.length})</option>
              <option value="sheet">Saved in Sheet ({kpiStats.savedCount})</option>
              <option value="unrecon">Unreconciled ({kpiStats.unreconCount})</option>
              <option value="recon">
                Reconciled ({kpiStats.savedCount - kpiStats.unreconCount})
              </option>
              {stagedRecords.length > 0 && (
                <option value="staged">Staged CSV ({stagedRecords.length})</option>
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={handleExportFilteredLedgerCsv}
            disabled={filteredRecords.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export CSV
          </button>
        </div>

        {/* Income Ledger Table */}
        <IncomeLedgerGrid
          records={filteredRecords}
          totalCount={filteredRecords.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          onEdit={(rec) => void handleOpenEdit(rec)}
          onToggleIsRecon={(rec, nextVal) => void handleToggleIsRecon(rec, nextVal)}
          updatingIsReconRow={updatingIsReconRow}
          allocationMap={incomeAllocMap}
          isLoading={isLoadingSheet && !hasLoadedSheet}
        />
      </main>

      {/* Modals */}
      <IncomeCsvMappingModal
        file={activeMappingFile}
        onClose={() => setMappingFileId(null)}
        onSave={handleSaveCsvMapping}
      />

      <IncomeEntryModal
        isOpen={entryModalMode !== null}
        mode={entryModalMode ?? 'create'}
        initialRecord={editingRecord}
        generatedIncId={draftManualId}
        lookups={lookups}
        allocationSummary={
          editingRecord ? incomeAllocMap.get(incomeRecordKey(editingRecord)) : undefined
        }
        bankEntries={bankEntries}
        bankAllocMap={bankAllocMap}
        isLoadingPartnerBank={isLoadingPartnerBank}
        isMutatingLink={isMutatingLink}
        onClose={() => setEntryModalMode(null)}
        onSubmit={handleEntryModalSubmit}
        onAddBankLink={handleAddBankLinkToIncome}
        onUnlinkBank={handleUnlinkBankFromIncome}
      />

      <IncomeConfirmModal
        action={pendingAction}
        spreadsheetTitle={sheetMeta?.spreadsheetTitle || 'Income_Ledger'}
        ledgerTabName={sheetMeta?.ledgerTabName || 'Income_Ledger'}
        isSubmitting={isWritingSheet}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => void handleConfirmMutation()}
      />
    </div>
  );
};
