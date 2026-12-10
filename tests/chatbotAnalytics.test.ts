import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatbotFilters } from '../src/types/chatbot';
import { CategoryBudgetRecord, ExpenseLookups, ExpenseRecord } from '../src/types/expense';
import { NormalizedTransaction } from '../src/types/statement';
import { parseBudgetTab } from '../src/services/expenseSheets';
import {
  buildCategoryComparisonCsvRows,
  buildLedgerSnapshot,
  CATEGORY_COMPARISON_CSV_COLUMNS,
  computeDashboardAnalytics,
} from '../src/utils/chatbotAnalytics';

const DEFAULT_FILTERS: ChatbotFilters = {
  ledgerScope: 'All',
  paymentStatus: 'All',
  linkState: 'All',
  pujaTag: 'all',
  startDate: '',
  endDate: '',
};

const LOOKUPS: ExpenseLookups = {
  categories: ['Food', 'Resources', 'Decoration'],
  statuses: ['Paid', 'Pending'],
  pujas: ['Puja', 'Regular'],
  paymentModes: ['Check', 'Card'],
  catSubcatMap: {
    Food: ['Prasad', 'Snacks'],
    Resources: ['Audio'],
    Decoration: ['Flowers'],
  },
};

function makeExpense(overrides: Partial<ExpenseRecord> = {}): ExpenseRecord {
  return {
    sheetRowNumber: overrides.sheetRowNumber ?? 2,
    expId: overrides.expId ?? 'EXP-1',
    date: overrides.date ?? '2026-10-10',
    amount: overrides.amount ?? 100,
    category: overrides.category ?? 'Food',
    subCategory: overrides.subCategory ?? '',
    description: overrides.description ?? 'Test expense',
    status: overrides.status ?? 'Paid',
    puja: overrides.puja ?? 'Puja',
    paymentMode: overrides.paymentMode ?? 'Card',
    reconSource: overrides.reconSource ?? '',
    reconSourceId: overrides.reconSourceId ?? '',
    isRecon: overrides.isRecon ?? 'No',
    sourceOrigin: 'sheet',
  };
}

function makeBankTx(overrides: Partial<NormalizedTransaction> = {}): NormalizedTransaction {
  const amount = overrides.amount ?? -50;
  return {
    rowKey: overrides.rowKey ?? `row-${overrides.uniqueId ?? 'B1'}`,
    flagKey: overrides.flagKey ?? `flag-${overrides.uniqueId ?? 'B1'}`,
    uniqueId: overrides.uniqueId ?? 'B1',
    date: overrides.date ?? '2026-10-10',
    amount,
    amountCents: overrides.amountCents ?? Math.round(amount * 100),
    transactionType: overrides.transactionType ?? 'Expense',
    description: overrides.description ?? 'Bank debit',
    referenceNumber: overrides.referenceNumber ?? '',
    source: overrides.source ?? 'CARD9130',
    sourceFile: 'Sheet',
    occurrenceIndex: 1,
    reviewStatus: overrides.reviewStatus ?? 'ok',
    syncStatus: 'already-in-sheet',
    targetId: overrides.targetId ?? '',
    isRecon: overrides.isRecon ?? 'No',
    category: overrides.category ?? '',
    notes: overrides.notes ?? '',
    sheetRowNumber: 2,
  };
}

test('parseBudgetTab parses headered, formatted, multi-row, and headerless Budget tabs while ignoring Total rows', () => {
  const headered = parseBudgetTab([
    ['Category', 'Budget'],
    ['Food', 500],
    ['Resources', '$250.50'],
    ['Food', 100],
    ['Total', 850.5],
  ]);
  assert.deepEqual(headered, [
    { category: 'Food', budgetCents: 60000, budgetUsd: 600 },
    { category: 'Resources', budgetCents: 25050, budgetUsd: 250.5 },
  ]);

  const headerless = parseBudgetTab([
    ['Decoration', '$400.00'],
    ['Grand Total', '$400.00'],
  ]);
  assert.deepEqual(headerless, [
    { category: 'Decoration', budgetCents: 40000, budgetUsd: 400 },
  ]);
});

test('comparative categoryBreakdown shows Uncategorized from Expense Ledger only, excludes blank Bank rows, and computes Budget, Over \\ Under & Puja/Regular KPIs', () => {
  const expenses: ExpenseRecord[] = [
    makeExpense({ expId: 'E1', amount: 120.5, category: 'Food', subCategory: 'Prasad' }),
    makeExpense({ expId: 'E2', amount: 45.25, category: '   ', status: 'Pending' }),
    makeExpense({ expId: 'E3', amount: 300, category: 'Resources', puja: 'Regular' }),
  ];

  const bankPuja: NormalizedTransaction[] = [
    makeBankTx({ uniqueId: 'BP1', amount: -100, category: 'food', targetId: 'E1', isRecon: 'Yes' }),
    makeBankTx({ uniqueId: 'BP2', amount: -75.4, category: '' }),
    makeBankTx({ uniqueId: 'BP3', amount: 500, transactionType: 'Income', category: 'Donations' }),
  ];

  const bankRegular: NormalizedTransaction[] = [
    makeBankTx({ uniqueId: 'BR1', amount: -210, category: 'Decoration' }),
    makeBankTx({ uniqueId: 'BR2', amount: -99, category: 'Food', reviewStatus: 'discarded' }),
    makeBankTx({ uniqueId: 'BR3', amount: -30, category: 'Uncategorized' }),
  ];

  const budgets: CategoryBudgetRecord[] = [
    { category: 'Food', budgetCents: 20000, budgetUsd: 200 },
    { category: 'Resources', budgetCents: 25000, budgetUsd: 250 },
    { category: 'Marketing', budgetCents: 15000, budgetUsd: 150 },
  ];

  const snapshot = buildLedgerSnapshot(
    expenses,
    LOOKUPS,
    bankPuja,
    bankRegular,
    DEFAULT_FILTERS,
    budgets
  );
  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);

  // Blank and legacy Uncategorized Bank rows remain blank in snapshot
  const bp2 = snapshot.bankTransactions.find((b) => b.uniqueId === 'BP2');
  const br3 = snapshot.bankTransactions.find((b) => b.uniqueId === 'BR3');
  assert.equal(bp2?.category, '');
  assert.equal(br3?.category, '');

  // Bank KPI split by Puja vs Regular (overall & unlinked)
  assert.equal(analytics.kpis.bankPujaExpenseCount, 2);
  assert.equal(analytics.kpis.bankPujaExpenseCents, 10000 + 7540);
  assert.equal(analytics.kpis.bankRegularExpenseCount, 2);
  assert.equal(analytics.kpis.bankRegularExpenseCents, 21000 + 3000);
  assert.equal(analytics.kpis.bankPujaUnlinkedCount, 1);
  assert.equal(analytics.kpis.bankPujaUnlinkedCents, 7540);
  assert.equal(analytics.kpis.bankRegularUnlinkedCount, 2);
  assert.equal(analytics.kpis.bankRegularUnlinkedCents, 21000 + 3000);

  // Sum of Expense category breakdown MUST equal KPI expenseTotalCents
  const sumExpCategoryCents = analytics.categoryBreakdown.reduce(
    (sum, item) => sum + item.totalCents,
    0
  );
  assert.equal(sumExpCategoryCents, analytics.kpis.expenseTotalCents);
  assert.equal(analytics.kpis.expenseTotalCents, 12050 + 4525 + 30000);

  // KPI bankExpenseTotalCents includes all non-discarded Bank Expenses (including blank categories)
  assert.equal(analytics.kpis.bankExpenseTotalCents, 10000 + 7540 + 21000 + 3000);

  // Sum of Bank category breakdown only includes categorized Bank Expenses (excludes blank BP2 and BR3)
  const sumBankCategoryCents = analytics.categoryBreakdown.reduce(
    (sum, item) => sum + item.bankTotalCents,
    0
  );
  assert.equal(sumBankCategoryCents, 10000 + 21000);

  // Case-insensitive merge ("food" -> "Food") + Under budget (Budget 200 - Exp 120.50 = +79.50)
  const food = analytics.categoryBreakdown.find((c) => c.category === 'Food');
  assert.ok(food);
  assert.equal(food.budgetCents, 20000);
  assert.equal(food.overUnderCents, 20000 - 12050);
  assert.equal(food.totalCents, 12050);
  assert.equal(food.bankTotalCents, 10000);
  assert.equal(food.varianceCents, 2050);

  // Over budget: Resources (Budget 250 - Exp 300 = -50 -> negative / red)
  const resources = analytics.categoryBreakdown.find((c) => c.category === 'Resources');
  assert.ok(resources);
  assert.equal(resources.budgetCents, 25000);
  assert.equal(resources.overUnderCents, -5000);

  // Budgeted category with $0 spend still appears (Budget 150 - Exp 0 = +150)
  const marketing = analytics.categoryBreakdown.find((c) => c.category === 'Marketing');
  assert.ok(marketing);
  assert.equal(marketing.budgetCents, 15000);
  assert.equal(marketing.overUnderCents, 15000);
  assert.equal(marketing.totalCents, 0);

  // Uncategorized ONLY contains Expense Ledger uncategorized rows (Bank count & total are 0)
  const uncat = analytics.categoryBreakdown.find((c) => c.category === 'Uncategorized');
  assert.ok(uncat);
  assert.equal(uncat.count, 1);
  assert.equal(uncat.totalCents, 4525);
  assert.equal(uncat.budgetCents, 0);
  assert.equal(uncat.overUnderCents, -4525);
  assert.equal(uncat.bankCount, 0);
  assert.equal(uncat.bankTotalCents, 0);
  assert.equal(uncat.varianceCents, 4525);

  // Bank-only categorized row still appears
  const deco = analytics.categoryBreakdown.find((c) => c.category === 'Decoration');
  assert.ok(deco);
  assert.equal(deco.count, 0);
  assert.equal(deco.totalCents, 0);
  assert.equal(deco.bankCount, 1);
  assert.equal(deco.bankTotalCents, 21000);

  // CSV export columns & rows match Table View plus exact Total row
  assert.deepEqual(CATEGORY_COMPARISON_CSV_COLUMNS, [
    'Category',
    'Budget',
    'Over \\ Under',
    'Expense Ledger',
    'Expense Count',
    'Bank Ledger',
    'Bank Count',
    'Diff (Exp - Bank)',
  ]);
  const csvRows = buildCategoryComparisonCsvRows(analytics.categoryBreakdown);
  assert.equal(csvRows.length, analytics.categoryBreakdown.length + 1);
  const totalRow = csvRows[csvRows.length - 1];
  assert.equal(totalRow.Category, `Total (${analytics.categoryBreakdown.length} categories)`);
  assert.equal(totalRow.Budget, '600.00');
  assert.equal(totalRow['Over \\ Under'], '134.25');
  assert.equal(totalRow['Expense Ledger'], '465.75');
  assert.equal(totalRow['Expense Count'], 3);
  assert.equal(totalRow['Bank Ledger'], '310.00');
  assert.equal(totalRow['Bank Count'], 2);
  assert.equal(totalRow['Diff (Exp - Bank)'], '155.75');
});

test('comparative categoryBreakdown omits Uncategorized row when only Bank has blank categories', () => {
  const expenses: ExpenseRecord[] = [
    makeExpense({ expId: 'E1', amount: 80, category: 'Food' }),
  ];
  const bankPuja: NormalizedTransaction[] = [
    makeBankTx({ uniqueId: 'BP1', amount: -80, category: 'Food' }),
    makeBankTx({ uniqueId: 'BP2', amount: -50, category: '' }),
  ];

  const snapshot = buildLedgerSnapshot(expenses, LOOKUPS, bankPuja, [], DEFAULT_FILTERS);
  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);

  assert.equal(
    analytics.categoryBreakdown.find((c) => c.category === 'Uncategorized'),
    undefined
  );
  assert.equal(analytics.categoryBreakdown.length, 1);
  assert.equal(analytics.categoryBreakdown[0].category, 'Food');
});

test('computeDashboardAnalytics calculates Accepted expense count and totals accurately', () => {
  const expenses: ExpenseRecord[] = [
    makeExpense({ expId: 'E1', amount: 150.25, status: 'Paid', category: 'Food' }),
    makeExpense({ expId: 'E2', amount: 82.4, status: 'Accepted', category: 'Food' }),
    makeExpense({ expId: 'E3', amount: 17.6, status: ' accepted ', category: 'Resources' }),
    makeExpense({ expId: 'E4', amount: 25, status: 'Pending', category: 'Resources' }),
  ];

  const snapshot = buildLedgerSnapshot(expenses, LOOKUPS, [], [], DEFAULT_FILTERS);
  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);

  assert.equal(analytics.kpis.paidCount, 1);
  assert.equal(analytics.kpis.paidCents, 15025);
  assert.equal(analytics.kpis.acceptedCount, 2);
  assert.equal(analytics.kpis.acceptedCents, 10000);
  assert.equal(analytics.kpis.acceptedUsd, 100);
  assert.equal(analytics.kpis.pendingCount, 1);
  assert.equal(analytics.kpis.pendingCents, 2500);
});

test('buildLedgerSnapshot and computeDashboardAnalytics exclude Seed Money sub-category and its exclusively reconciled Bank rows', () => {
  const lookupsWithSeed: ExpenseLookups = {
    ...LOOKUPS,
    catSubcatMap: {
      ...LOOKUPS.catSubcatMap,
      Resources: ['Audio', 'Seed Money'],
    },
  };

  const expenses: ExpenseRecord[] = [
    makeExpense({ expId: 'E1', amount: 200, category: 'Resources', subCategory: 'Audio', status: 'Paid', reconSourceId: 'BP1', isRecon: 'Yes' }),
    makeExpense({ expId: 'E_SEED_1', amount: 1500, category: 'Resources', subCategory: 'Seed Money', status: 'Paid', reconSourceId: 'BP_SEED_1', isRecon: 'Yes' }),
    makeExpense({ expId: 'E_SEED_2', amount: 500, category: 'Food', subCategory: '  seed   money ', status: 'Pending', reconSourceId: 'BP_SEED_2', isRecon: 'Yes' }),
    makeExpense({ expId: 'E_SEED_UNLINKED', amount: 300, category: 'Food', subCategory: 'SEED MONEY', status: 'Accepted' }),
  ];

  const bankPuja: NormalizedTransaction[] = [
    makeBankTx({ uniqueId: 'BP1', amount: -200, category: 'Resources', targetId: 'E1', isRecon: 'Yes' }),
    makeBankTx({ uniqueId: 'BP_SEED_1', amount: -1500, category: 'Resources', targetId: 'E_SEED_1', isRecon: 'Yes' }),
    // Matched via Expense reconSourceId even without Bank targetId backfilled
    makeBankTx({ uniqueId: 'BP_SEED_2', amount: -500, category: 'Food', targetId: '', isRecon: 'No' }),
    // Bank row shared with a real expense (M:N) must NOT be excluded
    makeBankTx({ uniqueId: 'BP_MIXED', amount: -250, category: 'Resources', targetId: 'E1, E_SEED_1', isRecon: 'Yes' }),
  ];

  const snapshot = buildLedgerSnapshot(expenses, lookupsWithSeed, bankPuja, [], DEFAULT_FILTERS);
  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);

  // Only the non-Seed-Money expense remains
  assert.deepEqual(
    snapshot.expenses.map((e) => e.expId),
    ['E1']
  );
  assert.equal(analytics.kpis.expenseCount, 1);
  assert.equal(analytics.kpis.expenseTotalCents, 20000);
  assert.equal(analytics.kpis.paidCents, 20000);
  assert.equal(analytics.kpis.pendingCents, 0);
  assert.equal(analytics.kpis.acceptedCents, 0);
  assert.equal(analytics.kpis.expenseUnlinkedCount, 0);

  // Exclusively Seed Money bank transactions are excluded; real and mixed bank rows remain
  assert.deepEqual(
    snapshot.bankTransactions.map((b) => b.uniqueId),
    ['BP1', 'BP_MIXED']
  );
  assert.equal(analytics.kpis.bankExpenseCount, 2);
  assert.equal(analytics.kpis.bankExpenseTotalCents, 20000 + 25000);
  assert.equal(analytics.kpis.bankUnlinkedCount, 0);

  // Category breakdown only reflects non-Seed-Money totals
  assert.equal(analytics.categoryBreakdown.length, 1);
  assert.equal(analytics.categoryBreakdown[0].category, 'Resources');
  assert.equal(analytics.categoryBreakdown[0].totalCents, 20000);
  assert.equal(analytics.categoryBreakdown[0].bankTotalCents, 45000);

  // Seed Money is also omitted from catSubcats
  assert.equal(
    snapshot.catSubcats.some((cs) => cs.subCategory.toLowerCase() === 'seed money'),
    false
  );
});
