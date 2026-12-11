import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Table2,
} from 'lucide-react';
import {
  ChatbotFilters,
  ChatbotLedgerScope,
  ChatbotLinkStateFilter,
  ChatbotPaymentStatusFilter,
  ChatMessage,
} from '../../types/chatbot';
import { CategoryBudgetRecord, ExpenseLookups, ExpenseRecord } from '../../types/expense';
import { IncomeLookups, IncomeRecord } from '../../types/income';
import { NormalizedTransaction } from '../../types/statement';
import {
  EXPENSE_SPREADSHEET_ID,
  fetchExpenseWorkspace,
} from '../../services/expenseSheets';
import {
  fetchIncomeWorkspace,
  INCOME_SPREADSHEET_ID,
} from '../../services/incomeSheets';
import {
  fetchSheetLedger,
  SheetsApiError,
  TARGET_SPREADSHEET_ID,
} from '../../services/googleSheets';
import { clearCachedToken, getAccessToken } from '../../services/firebaseAuth';
import {
  buildCategoryComparisonCsvRows,
  buildIncomeCategoryComparisonCsvRows,
  buildLedgerSnapshot,
  CATEGORY_COMPARISON_CSV_COLUMNS,
  computeDashboardAnalytics,
  exportRowsToCsv,
  formatUsd,
  INCOME_CATEGORY_COMPARISON_CSV_COLUMNS,
} from '../../utils/chatbotAnalytics';
import { sendChatQuery } from '../../services/chatbotApi';
import { ApiAuthError, fetchChatbotServerData } from '../../services/authApi';
import type { UserRole } from '../../types/auth';
import { GoogleSignInButton } from '../GoogleSignInButton';
import {
  CategoryBreakdownChart,
  DynamicChartRenderer,
  IncomeCategoryBreakdownChart,
} from './ChatbotCharts';
import { MarkdownMessage } from './MarkdownMessage';

interface ChatbotModuleProps {
  needsAuth: boolean;
  isLoggingIn: boolean;
  userRole?: UserRole;
  onSignIn: () => void;
  onAuthExpired: () => void;
  refreshNonce?: number;
}

const EMPTY_LOOKUPS: ExpenseLookups = {
  categories: [],
  statuses: [],
  pujas: [],
  paymentModes: [],
  catSubcatMap: {},
};

const EMPTY_INCOME_LOOKUPS: IncomeLookups = {
  categories: [],
  statuses: [],
  pujas: [],
  paymentModes: [],
  catSubcatMap: {},
};

const DEFAULT_FILTERS: ChatbotFilters = {
  ledgerScope: 'All',
  paymentStatus: 'All',
  linkState: 'All',
  pujaTag: 'all',
  startDate: '',
  endDate: '',
};

const STARTER_PROMPTS = [
  'Pie chart of Puja expenses by Category',
  'Summarize Income Ledger by Category vs Bank Income deposits',
  'Compare Paid vs Pending expenses by Category',
  'Show unlinked Bank expenses grouped by Source',
  'Compare Puja vs Regular spending and unlinked gaps',
  'Bar chart of monthly Expense Ledger vs Bank spending',
];

export const ChatbotModule: React.FC<ChatbotModuleProps> = ({
  needsAuth,
  isLoggingIn,
  userRole = 'Admin',
  onSignIn,
  onAuthExpired,
  refreshNonce = 0,
}) => {
  const isViewer = userRole === 'Viewer';
  const isFetchingRef = useRef(false);
  const prevRefreshNonceRef = useRef(refreshNonce);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // Loaded Google Sheets data
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expenseRecords, setExpenseRecords] = useState<ExpenseRecord[]>([]);
  const [expenseLookups, setExpenseLookups] = useState<ExpenseLookups>(EMPTY_LOOKUPS);
  const [categoryBudgets, setCategoryBudgets] = useState<CategoryBudgetRecord[]>([]);
  const [incomeRecords, setIncomeRecords] = useState<IncomeRecord[]>([]);
  const [incomeLookups, setIncomeLookups] = useState<IncomeLookups>(EMPTY_INCOME_LOOKUPS);
  const [incomeCategoryBudgets, setIncomeCategoryBudgets] = useState<CategoryBudgetRecord[]>([]);
  const [bankPujaTx, setBankPujaTx] = useState<NormalizedTransaction[]>([]);
  const [bankRegularTx, setBankRegularTx] = useState<NormalizedTransaction[]>([]);

  // Global dashboard & SQL filters
  const [dashboardView, setDashboardView] = useState<'expense' | 'income'>('expense');
  const [filters, setFilters] = useState<ChatbotFilters>(DEFAULT_FILTERS);
  const [categoryChartMode, setCategoryChartMode] = useState<'bar' | 'table'>('bar');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [drilldownTab, setDrilldownTab] = useState<'expenses' | 'bank' | 'income' | 'bank-income'>(
    'expenses'
  );
  const [drilldownSearch, setDrilldownSearch] = useState('');
  const [mobilePane, setMobilePane] = useState<'dashboard' | 'chat'>('dashboard');

  const handleSwitchDashboardView = (nextView: 'expense' | 'income') => {
    setDashboardView(nextView);
    setSelectedCategory(null);
    setDrilldownTab(nextView === 'expense' ? 'expenses' : 'income');
  };

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [promptInput, setPromptInput] = useState('');
  const [isSendingChat, setIsSendingChat] = useState(false);
  const [expandedSqlMessageIds, setExpandedSqlMessageIds] = useState<Record<string, boolean>>({});

  const loadAllLedgers = useCallback(
    async (options?: { explicitToken?: string; forceRefresh?: boolean }) => {
      if (isFetchingRef.current) return;

      if (isViewer) {
        isFetchingRef.current = true;
        setIsLoadingData(true);
        setLoadError(null);
        try {
          const data = await fetchChatbotServerData(Boolean(options?.forceRefresh));
          setExpenseRecords(data.records);
          setExpenseLookups(data.lookups);
          setCategoryBudgets(data.budgets ?? []);
          setIncomeRecords(data.incomeRecords ?? []);
          setIncomeLookups(data.incomeLookups ?? EMPTY_INCOME_LOOKUPS);
          setIncomeCategoryBudgets(data.incomeBudgets ?? []);
          setBankPujaTx(data.bankPujaTransactions);
          setBankRegularTx(data.bankRegularTransactions);
          setHasLoaded(true);
        } catch (err) {
          if (err instanceof ApiAuthError && err.status === 401) {
            onAuthExpired();
            setLoadError('Your Viewer session expired. Please request a new OTP code to continue.');
          } else {
            setLoadError(
              err instanceof Error
                ? err.message
                : 'Failed to load Expense Ledger, Income Ledger, and Bank Statements.'
            );
          }
        } finally {
          isFetchingRef.current = false;
          setIsLoadingData(false);
        }
        return;
      }

      const token = options?.explicitToken ?? (await getAccessToken());
      if (!token) {
        onAuthExpired();
        return;
      }

      isFetchingRef.current = true;
      setIsLoadingData(true);
      setLoadError(null);
      try {
        const [expWorkspace, incWorkspace, pujaBank, regularBank] = await Promise.all([
          fetchExpenseWorkspace(token, EXPENSE_SPREADSHEET_ID),
          fetchIncomeWorkspace(token, INCOME_SPREADSHEET_ID).catch(() => null),
          fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Puja'),
          fetchSheetLedger(token, TARGET_SPREADSHEET_ID, 'Regular'),
        ]);

        setExpenseRecords(expWorkspace.records);
        setExpenseLookups(expWorkspace.lookups);
        setCategoryBudgets(expWorkspace.budgets ?? []);
        setIncomeRecords(incWorkspace?.records ?? []);
        setIncomeLookups(incWorkspace?.lookups ?? EMPTY_INCOME_LOOKUPS);
        setIncomeCategoryBudgets(incWorkspace?.budgets ?? []);
        setBankPujaTx(pujaBank.transactions);
        setBankRegularTx(regularBank.transactions);
        setHasLoaded(true);
      } catch (err) {
        if (err instanceof SheetsApiError && (err.status === 401 || err.status === 403)) {
          clearCachedToken();
          onAuthExpired();
          setLoadError(
            'Your Google session expired or lacks Google Sheets permission. Please sign in with Google again.'
          );
        } else {
          setLoadError(
            err instanceof Error
              ? err.message
              : 'Failed to load Expense Ledger, Income Ledger, and Bank Statements from Google Sheets.'
          );
        }
      } finally {
        isFetchingRef.current = false;
        setIsLoadingData(false);
      }
    },
    [isViewer, onAuthExpired]
  );

  useEffect(() => {
    if (!needsAuth && !hasLoaded) {
      void loadAllLedgers();
    } else if (needsAuth) {
      setHasLoaded(false);
      setExpenseRecords([]);
      setExpenseLookups(EMPTY_LOOKUPS);
      setCategoryBudgets([]);
      setIncomeRecords([]);
      setIncomeLookups(EMPTY_INCOME_LOOKUPS);
      setIncomeCategoryBudgets([]);
      setBankPujaTx([]);
      setBankRegularTx([]);
    }
  }, [needsAuth, hasLoaded, loadAllLedgers]);

  useEffect(() => {
    if (refreshNonce !== prevRefreshNonceRef.current) {
      prevRefreshNonceRef.current = refreshNonce;
      if (!needsAuth) {
        void loadAllLedgers();
      }
    }
  }, [refreshNonce, needsAuth, loadAllLedgers]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, isSendingChat]);

  const snapshot = useMemo(
    () =>
      buildLedgerSnapshot(
        expenseRecords,
        expenseLookups,
        bankPujaTx,
        bankRegularTx,
        filters,
        categoryBudgets,
        incomeRecords,
        incomeLookups,
        incomeCategoryBudgets
      ),
    [
      expenseRecords,
      expenseLookups,
      bankPujaTx,
      bankRegularTx,
      filters,
      categoryBudgets,
      incomeRecords,
      incomeLookups,
      incomeCategoryBudgets,
    ]
  );

  const analytics = useMemo(
    () => computeDashboardAnalytics(snapshot, filters),
    [snapshot, filters]
  );

  const totalBudgetUsd = useMemo(() => {
    const cents = analytics.categoryBreakdown.reduce((sum, item) => sum + item.budgetCents, 0);
    return Math.round(cents) / 100;
  }, [analytics.categoryBreakdown]);

  const totalIncomeBudgetUsd = useMemo(() => {
    const cents = analytics.incomeCategoryBreakdown.reduce((sum, item) => sum + item.budgetCents, 0);
    return Math.round(cents) / 100;
  }, [analytics.incomeCategoryBreakdown]);

  const availablePujaTags = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const row of snapshot.expenses) {
      const tag = row.puja.trim();
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      list.push(tag);
    }
    for (const row of snapshot.incomes ?? []) {
      const tag = row.puja.trim();
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      list.push(tag);
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [snapshot.expenses, snapshot.incomes]);

  const selectedCategoryDetail = useMemo(() => {
    if (dashboardView !== 'expense' || !selectedCategory) return null;
    return (
      analytics.categoryBreakdown.find(
        (c) => c.category.toLowerCase() === selectedCategory.toLowerCase()
      ) ?? null
    );
  }, [analytics.categoryBreakdown, dashboardView, selectedCategory]);

  const selectedIncomeCategoryDetail = useMemo(() => {
    if (dashboardView !== 'income' || !selectedCategory) return null;
    return (
      analytics.incomeCategoryBreakdown.find(
        (c) => c.category.toLowerCase() === selectedCategory.toLowerCase()
      ) ?? null
    );
  }, [analytics.incomeCategoryBreakdown, dashboardView, selectedCategory]);

  const drilldownExpenses = useMemo(() => {
    const q = drilldownSearch.trim().toLowerCase();
    return analytics.filteredExpenses
      .filter((row) => {
        if (
          dashboardView === 'expense' &&
          selectedCategory &&
          row.category.toLowerCase() !== selectedCategory.toLowerCase()
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${row.expId} ${row.date} ${row.category} ${row.subCategory} ${row.description} ${row.status} ${row.puja} ${row.reconSource} ${row.reconSourceId}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [analytics.filteredExpenses, dashboardView, selectedCategory, drilldownSearch]);

  const drilldownBank = useMemo(() => {
    const q = drilldownSearch.trim().toLowerCase();
    return analytics.filteredBankExpenses
      .filter((row) => {
        if (
          dashboardView === 'expense' &&
          selectedCategory &&
          row.category.trim().toLowerCase() !== selectedCategory.toLowerCase()
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${row.uniqueId} ${row.date} ${row.source} ${row.category} ${row.description} ${row.referenceNumber} ${row.targetId}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [analytics.filteredBankExpenses, dashboardView, selectedCategory, drilldownSearch]);

  const drilldownIncomes = useMemo(() => {
    const q = drilldownSearch.trim().toLowerCase();
    return analytics.filteredIncomes
      .filter((row) => {
        if (
          dashboardView === 'income' &&
          selectedCategory &&
          row.category.toLowerCase() !== selectedCategory.toLowerCase()
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${row.incId} ${row.date} ${row.category} ${row.subCategory} ${row.description} ${row.status} ${row.puja} ${row.reconSource} ${row.reconSourceId} ${row.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [analytics.filteredIncomes, dashboardView, selectedCategory, drilldownSearch]);

  const drilldownBankIncomes = useMemo(() => {
    const q = drilldownSearch.trim().toLowerCase();
    return analytics.filteredBankIncomes
      .filter((row) => {
        if (
          dashboardView === 'income' &&
          selectedCategory &&
          row.category.trim().toLowerCase() !== selectedCategory.toLowerCase()
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${row.uniqueId} ${row.date} ${row.source} ${row.category} ${row.description} ${row.referenceNumber} ${row.targetId}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [analytics.filteredBankIncomes, dashboardView, selectedCategory, drilldownSearch]);

  const handleExportCurrentDashboardCsv = () => {
    if (drilldownTab === 'expenses') {
      const cols = [
        'Exp_ID',
        'Ledger',
        'Puja',
        'Date',
        'Amount',
        'Category',
        'Sub Category',
        'Status',
        'Payment Mode',
        'Description',
        'Recon Source',
        'Recon Source_ID',
      ];
      const rows = drilldownExpenses.map((r) => ({
        Exp_ID: r.expId,
        Ledger: r.ledgerGroup,
        Puja: r.puja,
        Date: r.date,
        Amount: r.amountUsd.toFixed(2),
        Category: r.category,
        'Sub Category': r.subCategory,
        Status: r.status,
        'Payment Mode': r.paymentMode,
        Description: r.description,
        'Recon Source': r.reconSource,
        'Recon Source_ID': r.reconSourceId,
      }));
      exportRowsToCsv('chatbot-expense-slice.csv', cols, rows);
    } else if (drilldownTab === 'income') {
      const cols = [
        'Inc_ID',
        'Ledger',
        'Puja',
        'Date',
        'Amount',
        'Category',
        'Sub Category',
        'Status',
        'Payment Mode',
        'Description',
        'Recon Source',
        'Recon Source_ID',
        'Notes',
      ];
      const rows = drilldownIncomes.map((r) => ({
        Inc_ID: r.incId,
        Ledger: r.ledgerGroup,
        Puja: r.puja,
        Date: r.date,
        Amount: r.amountUsd.toFixed(2),
        Category: r.category,
        'Sub Category': r.subCategory,
        Status: r.status,
        'Payment Mode': r.paymentMode,
        Description: r.description,
        'Recon Source': r.reconSource,
        'Recon Source_ID': r.reconSourceId,
        Notes: r.notes,
      }));
      exportRowsToCsv('chatbot-income-slice.csv', cols, rows);
    } else if (drilldownTab === 'bank-income') {
      const cols = [
        'Unique Transaction ID',
        'Account Tab',
        'Date',
        'Category',
        'Amount',
        'Source',
        'Description',
        'Reference #',
        'Target ID',
      ];
      const rows = drilldownBankIncomes.map((r) => ({
        'Unique Transaction ID': r.uniqueId,
        'Account Tab': r.accountTab,
        Date: r.date,
        Category: r.category,
        Amount: (r.amountCents / 100).toFixed(2),
        Source: r.source,
        Description: r.description,
        'Reference #': r.referenceNumber,
        'Target ID': r.targetId,
      }));
      exportRowsToCsv('chatbot-bank-income-slice.csv', cols, rows);
    } else {
      const cols = [
        'Unique Transaction ID',
        'Account Tab',
        'Date',
        'Category',
        'Amount',
        'Source',
        'Description',
        'Reference #',
        'Target ID',
      ];
      const rows = drilldownBank.map((r) => ({
        'Unique Transaction ID': r.uniqueId,
        'Account Tab': r.accountTab,
        Date: r.date,
        Category: r.category,
        Amount: (r.amountCents / 100).toFixed(2),
        Source: r.source,
        Description: r.description,
        'Reference #': r.referenceNumber,
        'Target ID': r.targetId,
      }));
      exportRowsToCsv('chatbot-bank-slice.csv', cols, rows);
    }
  };

  const handleExportCategoryComparisonCsv = () => {
    if (analytics.categoryBreakdown.length === 0) return;
    const rows = buildCategoryComparisonCsvRows(analytics.categoryBreakdown);
    const scopeSlug = filters.ledgerScope.toLowerCase();
    exportRowsToCsv(
      `category-expense-comparison-${scopeSlug}.csv`,
      CATEGORY_COMPARISON_CSV_COLUMNS,
      rows
    );
  };

  const handleExportIncomeCategoryComparisonCsv = () => {
    if (analytics.incomeCategoryBreakdown.length === 0) return;
    const rows = buildIncomeCategoryComparisonCsvRows(analytics.incomeCategoryBreakdown);
    const scopeSlug = filters.ledgerScope.toLowerCase();
    exportRowsToCsv(
      `category-income-comparison-${scopeSlug}.csv`,
      INCOME_CATEGORY_COMPARISON_CSV_COLUMNS,
      rows
    );
  };

  const submitPrompt = useCallback(
    async (textRaw: string) => {
      const prompt = textRaw.trim();
      if (!prompt || isSendingChat) return;

      setMobilePane('chat');
      setPromptInput('');

      const userMsg: ChatMessage = {
        id: `u-${crypto.randomUUID()}`,
        role: 'user',
        text: prompt,
        createdAt: new Date().toISOString(),
      };

      const historyPayload = messages
        .filter((m) => !m.error && m.text.trim())
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text }));

      setMessages((prev) => [...prev, userMsg]);
      setIsSendingChat(true);

      try {
        const resp = await sendChatQuery({
          message: prompt,
          history: historyPayload,
          snapshot,
        });

        const assistantMsg: ChatMessage = {
          id: `a-${crypto.randomUUID()}`,
          role: 'assistant',
          text: resp.answer,
          createdAt: new Date().toISOString(),
          sqlQueries: resp.sqlQueries,
          chartSpec: resp.chartSpec,
          tableData: resp.tableData,
          followUpPrompts: resp.followUpPrompts,
        };
        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        const errorText =
          err instanceof Error ? err.message : 'Unable to complete AI query.';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${crypto.randomUUID()}`,
            role: 'assistant',
            text: '',
            createdAt: new Date().toISOString(),
            error: errorText,
          },
        ]);
      } finally {
        setIsSendingChat(false);
      }
    },
    [isSendingChat, messages, snapshot]
  );

  const resetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setSelectedCategory(null);
    setDrilldownSearch('');
  };

  if (needsAuth) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-8 text-center">
          <h1 className="font-display text-lg font-semibold text-slate-900">
            AI Financial Chatbot & Analytics
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Connect your Google account to query your live Expense Ledger, Bank Statements, and Reconciliation gaps with exact SQL analytics and charts.
          </p>
          <div className="mt-6 flex justify-center">
            <GoogleSignInButton
              onClick={onSignIn}
              isLoading={isLoggingIn}
              label="Sign in with Google"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      {/* Global Filter & Controls Strip */}
      <div className="border-b border-slate-200 bg-white px-6 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Top Expense / Income View Toggle */}
            <div
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5"
              role="group"
              aria-label="Dashboard View Toggle"
            >
              <button
                type="button"
                onClick={() => handleSwitchDashboardView('expense')}
                aria-pressed={dashboardView === 'expense'}
                className={`rounded px-3 py-1 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  dashboardView === 'expense'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Expense
              </button>
              <button
                type="button"
                onClick={() => handleSwitchDashboardView('income')}
                aria-pressed={dashboardView === 'income'}
                className={`rounded px-3 py-1 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  dashboardView === 'income'
                    ? 'bg-emerald-700 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Income
              </button>
            </div>

            {userRole === 'Admin' && (
              <>
                {/* Ledger Scope */}
                <div
                  className="inline-flex items-center rounded-md bg-slate-100 p-0.5"
                  role="group"
                  aria-label="Ledger Scope Filter"
                >
                  {(['All', 'Puja', 'Regular'] as ChatbotLedgerScope[]).map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      onClick={() => setFilters((prev) => ({ ...prev, ledgerScope: scope }))}
                      className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        filters.ledgerScope === scope
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {scope === 'All' ? 'All Ledgers' : scope}
                    </button>
                  ))}
                </div>

                {/* Paid vs Pending (Expense view only) */}
                {dashboardView === 'expense' && (
                  <div
                    className="inline-flex items-center rounded-md bg-slate-100 p-0.5"
                    role="group"
                    aria-label="Payment Status Filter"
                  >
                    {(['All', 'Paid', 'Pending'] as ChatbotPaymentStatusFilter[]).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setFilters((prev) => ({ ...prev, paymentStatus: st }))}
                        className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                          filters.paymentStatus === st
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {st === 'All' ? 'Paid & Pending' : st}
                      </button>
                    ))}
                  </div>
                )}

                {/* Reconciliation Link State */}
                <div
                  className="inline-flex items-center rounded-md bg-slate-100 p-0.5"
                  role="group"
                  aria-label="Reconciliation Link Filter"
                >
                  {(['All', 'Unlinked', 'Linked'] as ChatbotLinkStateFilter[]).map((lk) => (
                    <button
                      key={lk}
                      type="button"
                      onClick={() => setFilters((prev) => ({ ...prev, linkState: lk }))}
                      className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        filters.linkState === lk
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lk === 'All' ? 'All Links' : lk}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Puja Tag Dropdown when multiple tags exist */}
            {availablePujaTags.length > 1 && (
              <select
                value={filters.pujaTag}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, pujaTag: e.target.value }))
                }
                aria-label="Filter by Puja Tag"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
              >
                <option value="all">All Puja Tags</option>
                {availablePujaTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            )}

            {/* Date range */}
            <div className="hidden items-center gap-1.5 xl:flex">
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, startDate: e.target.value }))
                }
                aria-label="Start Date"
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={filters.endDate}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, endDate: e.target.value }))
                }
                aria-label="End Date"
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 focus:border-teal-700 focus:outline-none"
              />
            </div>

            {(filters.ledgerScope !== 'All' ||
              filters.paymentStatus !== 'All' ||
              filters.linkState !== 'All' ||
              filters.pujaTag !== 'all' ||
              filters.startDate ||
              filters.endDate ||
              selectedCategory) && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Mobile pane toggle */}
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 lg:hidden">
              <button
                type="button"
                onClick={() => setMobilePane('dashboard')}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  mobilePane === 'dashboard' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Dashboard
              </button>
              <button
                type="button"
                onClick={() => setMobilePane('chat')}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  mobilePane === 'chat' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                AI Chat
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadAllLedgers({ forceRefresh: true })}
              disabled={isLoadingData}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isLoadingData ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh Data
            </button>

            <button
              type="button"
              onClick={handleExportCurrentDashboardCsv}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export CSV
            </button>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="mx-6 mt-4 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAllLedgers({ forceRefresh: true })}
            className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100 whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Two-Pane Workspace */}
      <div className="grid flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Left/Main Dashboard Pane */}
        <section
          className={`min-w-0 space-y-5 p-6 lg:col-span-7 ${
            mobilePane === 'dashboard' ? 'block' : 'hidden lg:block'
          }`}
        >
          {dashboardView === 'expense' ? (
            <>
              {/* Combined Summary KPI Cards: Expense Ledger & Bank Ledger side-by-side */}
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {/* Combined Expense Ledger Summary */}
                <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white px-4 py-4">
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-lg font-bold text-slate-900">Expense Ledger Total</span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          {analytics.kpis.expenseCount} items
                        </span>
                      </div>
                      <div className="font-mono text-xl font-semibold text-red-600 tabular-nums">
                        {formatUsd(analytics.kpis.expenseTotalUsd)}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                      <span className="text-blue-600">Budget {formatUsd(totalBudgetUsd)}</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-red-600">Paid {formatUsd(analytics.kpis.paidUsd)}</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-amber-700">Accepted {formatUsd(analytics.kpis.acceptedUsd)}</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-sky-700">Pending {formatUsd(analytics.kpis.pendingUsd)}</span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <span className="text-sm font-semibold text-slate-900">
                        Unreconciled Expense Ledger
                      </span>
                      <span className="font-mono text-xs text-slate-600 tabular-nums">
                        {analytics.kpis.expenseUnlinkedCount} items
                      </span>
                    </div>
                    <div className="font-mono text-base font-semibold text-red-600 tabular-nums">
                      {formatUsd(analytics.kpis.expenseUnlinkedUsd)}
                    </div>
                  </div>
                </div>

                {/* Combined Bank Ledger Summary */}
                <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white px-4 py-4">
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-lg font-bold text-slate-900">
                          All Bank Account Total (Expenses)
                        </span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          {analytics.kpis.bankExpenseCount} debits
                        </span>
                      </div>
                      <div className="font-mono text-xl font-semibold text-red-600 tabular-nums">
                        {formatUsd(analytics.kpis.bankExpenseTotalUsd)}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                      <span>
                        <span className="text-black">Puja</span>{' '}
                        <span className="text-red-600">{formatUsd(analytics.kpis.bankPujaExpenseUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankPujaExpenseCount})</span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>
                        <span className="text-black">Regular</span>{' '}
                        <span className="text-red-600">{formatUsd(analytics.kpis.bankRegularExpenseUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankRegularExpenseCount})</span>
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 border-t border-slate-100 pt-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-sm font-semibold text-slate-900">
                          Unreconciled Bank Ledger
                        </span>
                        <span className="font-mono text-xs text-slate-600 tabular-nums">
                          {analytics.kpis.bankUnlinkedCount} items
                        </span>
                      </div>
                      <div className="font-mono text-base font-semibold text-red-600 tabular-nums">
                        {formatUsd(analytics.kpis.bankUnlinkedUsd)}
                      </div>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] tabular-nums text-slate-500">
                      <span>
                        <span className="text-black">Puja</span>{' '}
                        <span className="text-red-600">{formatUsd(analytics.kpis.bankPujaUnlinkedUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankPujaUnlinkedCount})</span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>
                        <span className="text-black">Regular</span>{' '}
                        <span className="text-red-600">{formatUsd(analytics.kpis.bankRegularUnlinkedUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankRegularUnlinkedCount})</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Comparative Category Breakdown: Expense Ledger vs Bank Ledger */}
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      Category-Wise Expense Comparison (Expense vs Bank Ledger)
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Compares category totals across Expense & Bank Ledgers (&ldquo;Uncategorized&rdquo; reflects Expense Ledger only; blank Bank rows are excluded). Click any category to inspect.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportCategoryComparisonCsv}
                      disabled={analytics.categoryBreakdown.length === 0}
                      title="Export Category-Wise Expense Comparison table as CSV"
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Export CSV
                    </button>
                    <div className="inline-flex rounded-md bg-slate-100 p-0.5">
                      <button
                        type="button"
                        onClick={() => setCategoryChartMode('bar')}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          categoryChartMode === 'bar'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                        Bar Chart
                      </button>
                      <button
                        type="button"
                        onClick={() => setCategoryChartMode('table')}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          categoryChartMode === 'table'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Table View
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  {isLoadingData && !hasLoaded ? (
                    <div className="h-[265px] animate-pulse rounded bg-slate-100" />
                  ) : (
                    <CategoryBreakdownChart
                      items={analytics.categoryBreakdown}
                      chartMode={categoryChartMode}
                      selectedCategory={selectedCategory}
                      expenseLedgerTotalUsd={analytics.kpis.expenseTotalUsd}
                      bankLedgerTotalUsd={analytics.kpis.bankExpenseTotalUsd}
                      expenseCount={analytics.kpis.expenseCount}
                      bankExpenseCount={analytics.kpis.bankExpenseCount}
                      onSelectCategory={(cat) => {
                        const nextSelected = selectedCategory === cat ? null : cat;
                        setSelectedCategory(nextSelected);
                        if (nextSelected) {
                          const matched = analytics.categoryBreakdown.find(
                            (c) => c.category.toLowerCase() === nextSelected.toLowerCase()
                          );
                          if (matched && matched.count === 0 && matched.bankCount > 0) {
                            setDrilldownTab('bank');
                          } else {
                            setDrilldownTab('expenses');
                          }
                        }
                      }}
                    />
                  )}
                </div>

                {/* Category & Sub-Category Drill-Down when Category selected */}
                {selectedCategoryDetail && (
                  <div className="mt-4 border-t border-slate-200 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
                        <span className="font-semibold text-slate-900">
                          {selectedCategoryDetail.category}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-slate-700">
                          Budget: {formatUsd(selectedCategoryDetail.budgetUsd)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span
                          className={`font-mono font-medium tabular-nums ${
                            selectedCategoryDetail.overUnderCents < 0
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          Over \ Under: {formatUsd(selectedCategoryDetail.overUnderUsd)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-teal-800">
                          Expense: {formatUsd(selectedCategoryDetail.totalUsd)} ({selectedCategoryDetail.count})
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-slate-800">
                          Bank: {formatUsd(selectedCategoryDetail.bankTotalUsd)} ({selectedCategoryDetail.bankCount})
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void submitPrompt(
                              `Compare Expense Ledger vs Bank Ledger and show unlinked items for Category "${selectedCategoryDetail.category}"`
                            )
                          }
                          className="rounded border border-teal-700 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-100 whitespace-nowrap"
                        >
                          Ask AI about this Category
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedCategory(null)}
                          className="text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    {selectedCategoryDetail.subCategories.length === 0 ? (
                      <p className="mt-2.5 text-xs text-slate-500">
                        No Expense Ledger entries exist in "{selectedCategoryDetail.category}" under active filters. View matching Bank Expense Rows below.
                      </p>
                    ) : (
                      <div className="mt-3 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-slate-500">
                              <th className="py-1.5 font-medium">Sub-Category (Expense Ledger)</th>
                              <th className="py-1.5 text-right font-medium">Items</th>
                              <th className="py-1.5 text-right font-medium">Paid</th>
                              <th className="py-1.5 text-right font-medium">Pending</th>
                              <th className="py-1.5 text-right font-medium">Unlinked</th>
                              <th className="py-1.5 text-right font-medium">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {selectedCategoryDetail.subCategories.map((sub) => (
                              <tr key={sub.subCategory}>
                                <td className="py-2 font-medium text-slate-800">{sub.subCategory}</td>
                                <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                                  {sub.count}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-teal-700">
                                  {formatUsd(sub.paidUsd)}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-amber-700">
                                  {formatUsd(sub.pendingUsd)}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                                  {formatUsd(sub.unlinkedUsd)}
                                </td>
                                <td className="py-2 text-right font-mono font-medium tabular-nums text-slate-900">
                                  {formatUsd(sub.totalUsd)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Combined Summary KPI Cards: Income Ledger & Bank Account Income side-by-side */}
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {/* Income Ledger Summary */}
                <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white px-4 py-4">
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-lg font-bold text-slate-900">Income Ledger Total</span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          {analytics.kpis.incomeCount} items
                        </span>
                      </div>
                      <div className="font-mono text-xl font-semibold text-emerald-700 tabular-nums">
                        {formatUsd(analytics.kpis.incomeTotalUsd)}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                      <span className="text-blue-600">Budget {formatUsd(totalIncomeBudgetUsd)}</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-emerald-700">
                        Reconciled {formatUsd(analytics.kpis.incomeLinkedUsd)} ({analytics.kpis.incomeLinkedCount})
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-amber-700">
                        Unreconciled {formatUsd(analytics.kpis.incomeUnlinkedUsd)} ({analytics.kpis.incomeUnlinkedCount})
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-100 pt-2.5">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <span className="text-sm font-semibold text-slate-900">
                        Unreconciled Income Ledger
                      </span>
                      <span className="font-mono text-xs text-slate-600 tabular-nums">
                        {analytics.kpis.incomeUnlinkedCount} items
                      </span>
                    </div>
                    <div className="font-mono text-base font-semibold text-emerald-700 tabular-nums">
                      {formatUsd(analytics.kpis.incomeUnlinkedUsd)}
                    </div>
                  </div>
                </div>

                {/* Bank Account Income Summary */}
                <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white px-4 py-4">
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-lg font-bold text-slate-900">
                          All Bank Account Total (Income)
                        </span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          {analytics.kpis.bankIncomeCount} credits
                        </span>
                      </div>
                      <div className="font-mono text-xl font-semibold text-emerald-700 tabular-nums">
                        {formatUsd(analytics.kpis.bankIncomeTotalUsd)}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
                      <span>
                        <span className="text-black">Puja</span>{' '}
                        <span className="text-emerald-700">{formatUsd(analytics.kpis.bankPujaIncomeUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankPujaIncomeCount})</span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>
                        <span className="text-black">Regular</span>{' '}
                        <span className="text-emerald-700">{formatUsd(analytics.kpis.bankRegularIncomeUsd)}</span>{' '}
                        <span className="text-slate-400">({analytics.kpis.bankRegularIncomeCount})</span>
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 border-t border-slate-100 pt-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="text-sm font-semibold text-slate-900">
                          Unreconciled Bank Income
                        </span>
                        <span className="font-mono text-xs text-slate-600 tabular-nums">
                          {analytics.kpis.bankIncomeUnlinkedCount} items
                        </span>
                      </div>
                      <div className="font-mono text-base font-semibold text-emerald-700 tabular-nums">
                        {formatUsd(analytics.kpis.bankIncomeUnlinkedUsd)}
                      </div>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] tabular-nums text-slate-500">
                      <span>
                        <span className="text-black">Puja</span>{' '}
                        <span className="text-emerald-700">
                          {formatUsd(analytics.kpis.bankPujaIncomeUnlinkedUsd)}
                        </span>{' '}
                        <span className="text-slate-400">
                          ({analytics.kpis.bankPujaIncomeUnlinkedCount})
                        </span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>
                        <span className="text-black">Regular</span>{' '}
                        <span className="text-emerald-700">
                          {formatUsd(analytics.kpis.bankRegularIncomeUnlinkedUsd)}
                        </span>{' '}
                        <span className="text-slate-400">
                          ({analytics.kpis.bankRegularIncomeUnlinkedCount})
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Comparative Category Breakdown: Income Ledger vs Bank Ledger */}
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      Category-Wise Income Comparison (Income vs Bank Ledger)
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Compares category totals across Income & Bank Ledgers (&ldquo;Uncategorized&rdquo; reflects Income Ledger only; blank Bank rows are excluded). Click any category to inspect.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportIncomeCategoryComparisonCsv}
                      disabled={analytics.incomeCategoryBreakdown.length === 0}
                      title="Export Category-Wise Income Comparison table as CSV"
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Export CSV
                    </button>
                    <div className="inline-flex rounded-md bg-slate-100 p-0.5">
                      <button
                        type="button"
                        onClick={() => setCategoryChartMode('bar')}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          categoryChartMode === 'bar'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                        Bar Chart
                      </button>
                      <button
                        type="button"
                        onClick={() => setCategoryChartMode('table')}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          categoryChartMode === 'table'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Table View
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  {isLoadingData && !hasLoaded ? (
                    <div className="h-[265px] animate-pulse rounded bg-slate-100" />
                  ) : (
                    <IncomeCategoryBreakdownChart
                      items={analytics.incomeCategoryBreakdown}
                      chartMode={categoryChartMode}
                      selectedCategory={selectedCategory}
                      incomeLedgerTotalUsd={analytics.kpis.incomeTotalUsd}
                      bankLedgerTotalUsd={analytics.kpis.bankIncomeTotalUsd}
                      incomeCount={analytics.kpis.incomeCount}
                      bankIncomeCount={analytics.kpis.bankIncomeCount}
                      onSelectCategory={(cat) => {
                        const nextSelected = selectedCategory === cat ? null : cat;
                        setSelectedCategory(nextSelected);
                        if (nextSelected) {
                          const matched = analytics.incomeCategoryBreakdown.find(
                            (c) => c.category.toLowerCase() === nextSelected.toLowerCase()
                          );
                          if (matched && matched.count === 0 && matched.bankCount > 0) {
                            setDrilldownTab('bank-income');
                          } else {
                            setDrilldownTab('income');
                          }
                        }
                      }}
                    />
                  )}
                </div>

                {/* Income Category & Sub-Category Drill-Down when Category selected */}
                {selectedIncomeCategoryDetail && (
                  <div className="mt-4 border-t border-slate-200 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
                        <span className="font-semibold text-slate-900">
                          {selectedIncomeCategoryDetail.category}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-slate-700">
                          Budget: {formatUsd(selectedIncomeCategoryDetail.budgetUsd)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span
                          className={`font-mono font-medium tabular-nums ${
                            selectedIncomeCategoryDetail.overUnderCents < 0
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          Over \ Under:{' '}
                          {selectedIncomeCategoryDetail.overUnderCents > 0 ? '+' : ''}
                          {formatUsd(selectedIncomeCategoryDetail.overUnderUsd)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-emerald-700">
                          Income: {formatUsd(selectedIncomeCategoryDetail.totalUsd)} ({selectedIncomeCategoryDetail.count})
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono tabular-nums text-slate-800">
                          Bank: {formatUsd(selectedIncomeCategoryDetail.bankTotalUsd)} ({selectedIncomeCategoryDetail.bankCount})
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void submitPrompt(
                              `Compare Income Ledger vs Bank Ledger and show unlinked items for Category "${selectedIncomeCategoryDetail.category}"`
                            )
                          }
                          className="rounded border border-emerald-700 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                        >
                          Ask AI about this Category
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedCategory(null)}
                          className="text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    {selectedIncomeCategoryDetail.subCategories.length === 0 ? (
                      <p className="mt-2.5 text-xs text-slate-500">
                        No Income Ledger entries exist in "{selectedIncomeCategoryDetail.category}" under active filters. View matching Bank Income Rows below.
                      </p>
                    ) : (
                      <div className="mt-3 overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-slate-500">
                              <th className="py-1.5 font-medium">Sub-Category (Income Ledger)</th>
                              <th className="py-1.5 text-right font-medium">Items</th>
                              <th className="py-1.5 text-right font-medium">Reconciled</th>
                              <th className="py-1.5 text-right font-medium">Unreconciled</th>
                              <th className="py-1.5 text-right font-medium">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {selectedIncomeCategoryDetail.subCategories.map((sub) => (
                              <tr key={sub.subCategory}>
                                <td className="py-2 font-medium text-slate-800">{sub.subCategory}</td>
                                <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                                  {sub.count}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-emerald-700">
                                  {formatUsd(sub.linkedUsd)}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-amber-700">
                                  {formatUsd(sub.unlinkedUsd)}
                                </td>
                                <td className="py-2 text-right font-mono font-medium tabular-nums text-slate-900">
                                  {formatUsd(sub.totalUsd)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Drill-Down Records Table */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex flex-wrap rounded-md bg-slate-100 p-0.5">
                  {dashboardView === 'expense' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setDrilldownTab('expenses')}
                        className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          drilldownTab === 'expenses'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Expense Rows ({drilldownExpenses.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDrilldownTab('bank')}
                        className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          drilldownTab === 'bank'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Bank Expenses ({drilldownBank.length})
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setDrilldownTab('income')}
                        className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          drilldownTab === 'income'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Income Rows ({drilldownIncomes.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDrilldownTab('bank-income')}
                        className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                          drilldownTab === 'bank-income'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Bank Income ({drilldownBankIncomes.length})
                      </button>
                    </>
                  )}
                </div>

                {selectedCategory && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategory(null)}
                    className={`text-xs hover:underline whitespace-nowrap ${
                      dashboardView === 'income' ? 'text-emerald-700' : 'text-teal-700'
                    }`}
                  >
                    Filter: {selectedCategory} (Clear)
                  </button>
                )}
              </div>

              <div className="relative w-full sm:w-64">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={drilldownSearch}
                  onChange={(e) => setDrilldownSearch(e.target.value)}
                  placeholder="Search ID, description, category..."
                  className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>

            <div className="max-h-[320px] overflow-auto">
              {drilldownTab === 'expenses' ? (
                drilldownExpenses.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    No Expense Ledger rows match the current slice.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-4 py-2 font-medium">Exp_ID</th>
                        <th className="px-3 py-2 font-medium">Date</th>
                        <th className="px-3 py-2 font-medium">Category</th>
                        <th className="px-3 py-2 text-right font-medium">Amount</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Description</th>
                        <th className="px-4 py-2 font-medium">Recon ID</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {drilldownExpenses.slice(0, 100).map((row) => (
                        <tr key={row.expId} className="hover:bg-slate-50">
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                            {row.expId}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {row.date}
                          </td>
                          <td className="px-3 py-2 text-slate-800 whitespace-nowrap">
                            {row.category}
                            {row.subCategory && row.subCategory !== 'Unspecified'
                              ? ` / ${row.subCategory}`
                              : ''}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-medium tabular-nums text-slate-900 whitespace-nowrap">
                            {formatUsd(row.amountUsd)}
                          </td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                            {row.status}
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-2 text-slate-600">
                            {row.description}
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {row.reconSourceId || 'Unlinked'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : drilldownTab === 'income' ? (
                drilldownIncomes.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    No Income Ledger rows match the current slice.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-4 py-2 font-medium">Inc_ID</th>
                        <th className="px-3 py-2 font-medium">Date</th>
                        <th className="px-3 py-2 font-medium">Category</th>
                        <th className="px-3 py-2 text-right font-medium">Amount</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Description</th>
                        <th className="px-4 py-2 font-medium">Recon ID</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {drilldownIncomes.slice(0, 100).map((row) => (
                        <tr key={row.incId} className="hover:bg-slate-50">
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                            {row.incId}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {row.date}
                          </td>
                          <td className="px-3 py-2 text-slate-800 whitespace-nowrap">
                            {row.category}
                            {row.subCategory && row.subCategory !== 'Unspecified'
                              ? ` / ${row.subCategory}`
                              : ''}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-medium tabular-nums text-emerald-700 whitespace-nowrap">
                            {formatUsd(row.amountUsd)}
                          </td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                            {row.status}
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-2 text-slate-600">
                            {row.description}
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {row.reconSourceId || 'Unlinked'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : drilldownTab === 'bank-income' ? (
                drilldownBankIncomes.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    No Bank Income rows match the current slice.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-4 py-2 font-medium">Tab</th>
                        <th className="px-3 py-2 font-medium">Date</th>
                        <th className="px-3 py-2 font-medium">Category</th>
                        <th className="px-3 py-2 text-right font-medium">Amount</th>
                        <th className="px-3 py-2 font-medium">Source</th>
                        <th className="px-3 py-2 font-medium">Description</th>
                        <th className="px-4 py-2 font-medium">Target ID</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {drilldownBankIncomes.slice(0, 100).map((row) => (
                        <tr key={`${row.accountTab}-${row.uniqueId}`} className="hover:bg-slate-50">
                          <td className="px-4 py-2 text-slate-700 whitespace-nowrap">
                            {row.accountTab}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {row.date}
                          </td>
                          <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                            {row.category || '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-medium tabular-nums text-emerald-700 whitespace-nowrap">
                            {formatUsd(row.amountUsd)}
                          </td>
                          <td className="px-3 py-2 font-medium text-slate-800 whitespace-nowrap">
                            {row.source}
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-2 text-slate-600">
                            {row.description}
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {row.targetId || 'Unlinked'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : drilldownBank.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No Bank Expense rows match the current slice.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-4 py-2 font-medium">Tab</th>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Category</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 font-medium">Source</th>
                      <th className="px-3 py-2 font-medium">Description</th>
                      <th className="px-4 py-2 font-medium">Target ID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {drilldownBank.slice(0, 100).map((row) => (
                      <tr key={`${row.accountTab}-${row.uniqueId}`} className="hover:bg-slate-50">
                        <td className="px-4 py-2 text-slate-700 whitespace-nowrap">
                          {row.accountTab}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {row.date}
                        </td>
                        <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                          {row.category || '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-medium tabular-nums text-slate-900 whitespace-nowrap">
                          {formatUsd(row.amountUsd)}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-800 whitespace-nowrap">
                          {row.source}
                        </td>
                        <td className="max-w-[220px] truncate px-3 py-2 text-slate-600">
                          {row.description}
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {row.targetId || 'Unlinked'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </section>

        {/* Right Sticky Multi-Turn Text-to-SQL AI Assistant Rail */}
        <aside
          className={`flex flex-col border-t border-slate-200 bg-white lg:col-span-5 lg:h-[calc(100vh-114px)] lg:sticky lg:top-[114px] lg:border-t-0 lg:border-l ${
            mobilePane === 'chat' ? 'flex min-h-[70vh]' : 'hidden lg:flex'
          }`}
        >
          {/* Chat Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-teal-700 shrink-0" aria-hidden="true" />
                <h2 className="font-display text-sm font-semibold text-slate-900 truncate">
                  AI Assistant - Bank, Expense & Income Analysis
                </h2>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                Read-Only Text-to-SQL
              </div>
            </div>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setExpandedSqlMessageIds({});
                }}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                New Chat
              </button>
            )}
          </div>

          {/* Messages Stream */}
          <div ref={chatScrollRef} className="flex-1 space-y-4 overflow-y-auto p-5">
            {messages.length === 0 ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Ask anything across your Expense, Income & Bank Ledgers
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Questions are translated into read-only SQLite queries over exact integer cents—supporting joins across expenses, income, and bank statements, category rollups, reconciliation gaps, dynamic Bar/Pie charts, and CSV exports.
                  </p>
                  {!isViewer && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${EXPENSE_SPREADSHEET_ID}/edit`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                      >
                        Expense Sheet
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                      <span aria-hidden="true">·</span>
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${INCOME_SPREADSHEET_ID}/edit`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                      >
                        Income Sheet
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                      <span aria-hidden="true">·</span>
                      <a
                        href={`https://docs.google.com/spreadsheets/d/${TARGET_SPREADSHEET_ID}/edit`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                      >
                        Bank Sheet
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-2 text-xs font-medium text-slate-500">
                    Starter Queries
                  </div>
                  <div className="flex flex-col gap-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={isLoadingData || isSendingChat}
                        onClick={() => void submitPrompt(prompt)}
                        className="rounded-md border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:border-teal-600 hover:bg-teal-50/40 hover:text-slate-900 disabled:opacity-50"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[88%] rounded-lg bg-slate-900 px-3.5 py-2.5 text-sm text-white">
                        {msg.text}
                      </div>
                    </div>
                  );
                }

                const showSql = Boolean(expandedSqlMessageIds[msg.id]);

                return (
                  <div
                    key={msg.id}
                    className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
                  >
                    {msg.error ? (
                      <div className="flex items-start gap-2 text-xs text-red-700">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{msg.error}</span>
                      </div>
                    ) : (
                      <>
                        <MarkdownMessage content={msg.text} />

                        {msg.chartSpec && <DynamicChartRenderer spec={msg.chartSpec} />}

                        {msg.tableData && msg.tableData.rows.length > 0 && (
                          <div className="rounded-md border border-slate-200">
                            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
                              <span className="text-[11px] font-medium text-slate-600 font-mono tabular-nums">
                                {msg.tableData.rows.length} rows returned
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  exportRowsToCsv(
                                    'chatbot-query-results.csv',
                                    msg.tableData!.columns,
                                    msg.tableData!.rows
                                  )
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:underline whitespace-nowrap"
                              >
                                <Download className="h-3 w-3" aria-hidden="true" />
                                Export CSV
                              </button>
                            </div>
                            <div className="max-h-[220px] overflow-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 bg-white text-slate-500">
                                  <tr className="border-b border-slate-200">
                                    {msg.tableData.columns.map((col) => {
                                      const isCurrency =
                                        msg.tableData!.currencyColumns?.includes(col);
                                      return (
                                        <th
                                          key={col}
                                          className={`px-2.5 py-1.5 font-medium whitespace-nowrap ${
                                            isCurrency ? 'text-right' : ''
                                          }`}
                                        >
                                          {col}
                                        </th>
                                      );
                                    })}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {msg.tableData.rows.slice(0, 15).map((row, rIdx) => (
                                    <tr key={rIdx}>
                                      {msg.tableData!.columns.map((col) => {
                                        const isCurrency =
                                          msg.tableData!.currencyColumns?.includes(col);
                                        const val = row[col];
                                        const numVal = Number(val);
                                        const formatted =
                                          isCurrency &&
                                          val !== '' &&
                                          val !== null &&
                                          Number.isFinite(numVal)
                                            ? formatUsd(numVal)
                                            : String(val ?? '');
                                        return (
                                          <td
                                            key={col}
                                            className={`px-2.5 py-1.5 whitespace-nowrap ${
                                              isCurrency
                                                ? 'text-right font-mono tabular-nums text-slate-900'
                                                : 'text-slate-700'
                                            }`}
                                          >
                                            {formatted}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {msg.sqlQueries && msg.sqlQueries.length > 0 && (
                          <div className="border-t border-slate-100 pt-2">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSqlMessageIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                            >
                              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                View SQL ({msg.sqlQueries.length})
                              </span>
                              {showSql ? (
                                <ChevronUp className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                              )}
                            </button>

                            {showSql && (
                              <div className="mt-2 space-y-2">
                                {msg.sqlQueries.map((q, qIdx) => (
                                  <div
                                    key={qIdx}
                                    className="rounded border border-slate-200 bg-slate-50 p-2.5"
                                  >
                                    <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
                                      <span>{q.purpose}</span>
                                      <span className="font-mono tabular-nums">
                                        {q.rowCount} rows · {q.durationMs}ms
                                      </span>
                                    </div>
                                    <pre className="overflow-x-auto font-mono text-[11px] text-slate-800">
                                      {q.sql}
                                    </pre>
                                    {q.error && (
                                      <div className="mt-1 text-[11px] text-red-600">
                                        Error (auto-corrected): {q.error}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {msg.followUpPrompts && msg.followUpPrompts.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 border-t border-slate-100 pt-2.5">
                            {msg.followUpPrompts.map((fp) => (
                              <button
                                key={fp}
                                type="button"
                                disabled={isSendingChat}
                                onClick={() => void submitPrompt(fp)}
                                className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-left text-[11px] font-medium text-slate-700 hover:border-teal-600 hover:bg-teal-50/40 hover:text-slate-900 disabled:opacity-50"
                              >
                                {fp}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })
            )}

            {isSendingChat && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                Running read-only SQL queries and analyzing your ledgers...
              </div>
            )}
          </div>

          {/* Prompt Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitPrompt(promptInput);
            }}
            className="border-t border-slate-200 bg-white p-4"
          >
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submitPrompt(promptInput);
                  }
                }}
                placeholder="Ask about Puja expenses, income, charts, or unlinked gaps..."
                disabled={isLoadingData || isSendingChat}
                className="flex-1 resize-none rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none disabled:bg-slate-50"
              />
              <button
                type="submit"
                disabled={isLoadingData || isSendingChat || !promptInput.trim()}
                className="inline-flex h-[38px] items-center gap-1.5 rounded-md bg-teal-700 px-4 text-xs font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Send
              </button>
            </div>
          </form>
        </aside>
      </div>
    </div>
  );
};
