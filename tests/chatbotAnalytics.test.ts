import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatbotFilters } from '../src/types/chatbot';
import { ExpenseLookups, ExpenseRecord } from '../src/types/expense';
import { NormalizedTransaction } from '../src/types/statement';
import { buildLedgerSnapshot, computeDashboardAnalytics } from '../src/utils/chatbotAnalytics';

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

test('comparative categoryBreakdown groups blank Expense and Bank categories under Uncategorized and matches ledger totals', () => {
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
  ];

  const snapshot = buildLedgerSnapshot(expenses, LOOKUPS, bankPuja, bankRegular, DEFAULT_FILTERS);
  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);

  // Sum of Expense category breakdown MUST equal KPI expenseTotalCents
  const sumExpCategoryCents = analytics.categoryBreakdown.reduce(
    (sum, item) => sum + item.totalCents,
    0
  );
  assert.equal(sumExpCategoryCents, analytics.kpis.expenseTotalCents);
  assert.equal(analytics.kpis.expenseTotalCents, 12050 + 4525 + 30000);

  // Sum of Bank category breakdown MUST equal KPI bankExpenseTotalCents (discarded and Income excluded)
  const sumBankCategoryCents = analytics.categoryBreakdown.reduce(
    (sum, item) => sum + item.bankTotalCents,
    0
  );
  assert.equal(sumBankCategoryCents, analytics.kpis.bankExpenseTotalCents);
  assert.equal(analytics.kpis.bankExpenseTotalCents, 10000 + 7540 + 21000);

  // Case-insensitive merge ("food" -> "Food")
  const food = analytics.categoryBreakdown.find((c) => c.category === 'Food');
  assert.ok(food);
  assert.equal(food.totalCents, 12050);
  assert.equal(food.bankTotalCents, 10000);
  assert.equal(food.varianceCents, 2050);

  // Uncategorized merges blank Expense & blank Bank rows
  const uncat = analytics.categoryBreakdown.find((c) => c.category === 'Uncategorized');
  assert.ok(uncat);
  assert.equal(uncat.count, 1);
  assert.equal(uncat.totalCents, 4525);
  assert.equal(uncat.bankCount, 1);
  assert.equal(uncat.bankTotalCents, 7540);
  assert.equal(uncat.varianceCents, 4525 - 7540);

  // Bank-only category appears too
  const deco = analytics.categoryBreakdown.find((c) => c.category === 'Decoration');
  assert.ok(deco);
  assert.equal(deco.count, 0);
  assert.equal(deco.totalCents, 0);
  assert.equal(deco.bankCount, 1);
  assert.equal(deco.bankTotalCents, 21000);
});
