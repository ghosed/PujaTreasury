import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseIncomeCatSubcatTab,
  parseIncomeLookUpTab,
} from '../src/services/incomeSheets.ts';
import {
  detectIncomeCsvMapping,
  processIncomeCsvs,
} from '../src/utils/incomeProcessor.ts';
import { findIncomeMatches } from '../src/utils/reconciler.ts';
import {
  planCommitReconLinks,
  planUnlinkReconLink,
} from '../src/utils/reconMutations.ts';
import {
  buildIncomeCategoryComparisonCsvRows,
  buildLedgerSnapshot,
  computeDashboardAnalytics,
} from '../src/utils/chatbotAnalytics.ts';
import { runReadOnlySqlOnSnapshot } from '../server/sqlEngine.ts';
import type { ChatbotFilters } from '../src/types/chatbot.ts';
import type { CategoryBudgetRecord, ExpenseLookups } from '../src/types/expense.ts';
import type {
  IncomeLookups,
  IncomeRecord,
  UploadedIncomeCsv,
} from '../src/types/income.ts';
import type { NormalizedTransaction } from '../src/types/statement.ts';

const INCOME_LOOKUPS: IncomeLookups = {
  categories: ['Donations', 'Sponsorship', 'Tickets', 'Prasad'],
  statuses: ['Received', 'Pending', 'Deposited'],
  pujas: ['Durga Puja', 'Puja', 'Regular'],
  paymentModes: ['Zelle', 'Stripe', 'Check', 'Cash'],
  catSubcatMap: {
    Donations: ['General', 'Chanda'],
    Sponsorship: ['Gold', 'Silver'],
    Tickets: ['Dinner', 'Cultural'],
  },
};

const EXPENSE_LOOKUPS: ExpenseLookups = {
  categories: ['Food'],
  statuses: ['Paid', 'Pending'],
  pujas: ['Puja', 'Regular'],
  paymentModes: ['Card'],
  catSubcatMap: { Food: ['Prasad'] },
};

const DEFAULT_FILTERS: ChatbotFilters = {
  ledgerScope: 'All',
  paymentStatus: 'All',
  linkState: 'All',
  pujaTag: 'all',
  startDate: '',
  endDate: '',
};

function makeIncome(overrides: Partial<IncomeRecord> = {}): IncomeRecord {
  return {
    sheetRowNumber: overrides.sheetRowNumber ?? 2,
    incId: overrides.incId ?? 'INC-101',
    date: overrides.date ?? '2026-10-12',
    amount: overrides.amount ?? 500,
    category: overrides.category ?? 'Donations',
    subCategory: overrides.subCategory ?? 'Chanda',
    description: overrides.description ?? 'Donor Zelle transfer',
    status: overrides.status ?? 'Received',
    puja: overrides.puja ?? 'Durga Puja',
    paymentMode: overrides.paymentMode ?? 'Zelle',
    reconSource: overrides.reconSource ?? '',
    reconSourceId: overrides.reconSourceId ?? '',
    isRecon: overrides.isRecon ?? 'No',
    notes: overrides.notes ?? '',
    sourceOrigin: 'sheet',
  };
}

function makeBankIncomeTx(
  overrides: Partial<NormalizedTransaction> = {}
): NormalizedTransaction {
  const amount = overrides.amount ?? 500;
  return {
    rowKey: overrides.rowKey ?? `row-${overrides.uniqueId ?? 'BI-1'}`,
    flagKey: overrides.flagKey ?? `flag-${overrides.uniqueId ?? 'BI-1'}`,
    uniqueId: overrides.uniqueId ?? 'BI-1',
    date: overrides.date ?? '2026-10-12',
    amount,
    amountCents: overrides.amountCents ?? Math.round(amount * 100),
    transactionType: overrides.transactionType ?? 'Income',
    description: overrides.description ?? 'Zelle credit from Donor',
    referenceNumber: overrides.referenceNumber ?? '',
    source: overrides.source ?? 'Zelle',
    sourceFile: 'Sheet',
    occurrenceIndex: 1,
    reviewStatus: overrides.reviewStatus ?? 'ok',
    syncStatus: 'already-in-sheet',
    targetId: overrides.targetId ?? '',
    isRecon: overrides.isRecon ?? 'No',
    category: overrides.category ?? '',
    notes: overrides.notes ?? '',
    sheetRowNumber: overrides.sheetRowNumber ?? 2,
  };
}

test('parseIncomeLookUpTab prefers Income Category over Expense Category and parses CatSubcat', () => {
  const parsed = parseIncomeLookUpTab([
    ['Expense Category', 'Income Category', 'Status', 'Puja', 'Payment Mode'],
    ['Food', 'Donations', 'Received', 'Durga Puja', 'Zelle'],
    ['Venue', 'Sponsorship', 'Pending', 'Regular', 'Stripe'],
    ['Audio', 'Donations', 'Deposited', 'Puja', 'Check'],
  ]);

  assert.deepEqual(parsed.categories, ['Donations', 'Sponsorship']);
  assert.deepEqual(parsed.statuses, ['Received', 'Pending', 'Deposited']);
  assert.deepEqual(parsed.pujas, ['Durga Puja', 'Regular', 'Puja']);
  assert.deepEqual(parsed.paymentModes, ['Zelle', 'Stripe', 'Check']);

  const catSubcat = parseIncomeCatSubcatTab([
    ['Category', 'Sub Category'],
    ['Donations', 'General, Chanda'],
    ['Sponsorship', 'Gold'],
  ]);
  assert.deepEqual(catSubcat, {
    Donations: ['General', 'Chanda'],
    Sponsorship: ['Gold'],
  });
});

test('processIncomeCsvs imports all valid rows regardless of status/request type and deduplicates by Inc_ID', () => {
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
    'Notes',
  ];
  const detected = detectIncomeCsvMapping(headers);
  assert.equal(detected.status, 'ready');

  const csv: UploadedIncomeCsv = {
    id: 'csv-1',
    fileName: 'income-batch.csv',
    headers,
    rows: [
      // Duplicate of existing sheet record INC-101 -> should be skipped
      {
        Inc_ID: 'INC-101',
        Date: '10/12/2026',
        Amount: '$500.00',
        Category: 'donations',
        'Sub Category': 'chanda',
        Description: 'Existing donor',
        Status: 'Received',
        Puja: 'Durga Puja',
        'Payment Mode': 'zelle',
        Notes: 'Already synced',
      },
      // Pending status (must still be imported — NO Accepted/Paid filter!)
      {
        Inc_ID: 'INC-202',
        Date: '10/13/2026',
        Amount: '250.50',
        Category: 'sponsorship',
        'Sub Category': 'gold',
        Description: 'Sponsor pledge',
        Status: 'pending',
        Puja: 'durga puja',
        'Payment Mode': 'check',
        Notes: 'Check mailed',
      },
      // Duplicate within CSV batch -> skipped
      {
        Inc_ID: 'inc-202',
        Date: '10/13/2026',
        Amount: '250.50',
        Category: 'Sponsorship',
        'Sub Category': 'Gold',
        Description: 'Sponsor pledge duplicate',
        Status: 'Pending',
        Puja: 'Durga Puja',
        'Payment Mode': 'Check',
        Notes: '',
      },
      // Missing Inc_ID -> auto-generated deterministic ID
      {
        Inc_ID: '',
        Date: '10/14/2026',
        Amount: '125',
        Category: 'Tickets',
        'Sub Category': 'Dinner',
        Description: 'Dinner tickets batch',
        Status: 'Draft',
        Puja: 'Puja',
        'Payment Mode': 'Stripe',
        Notes: 'No ID in source CSV',
      },
    ],
    mapping: detected.mapping,
    mappingStatus: 'ready',
  };

  const existingIds = new Set<string>(['inc-101']);
  const { stagedRecords, summary } = processIncomeCsvs([csv], existingIds, INCOME_LOOKUPS);

  assert.equal(summary.totalRawRows, 4);
  assert.equal(summary.readyToAppend, 2);
  assert.equal(summary.alreadyInSheet, 1);
  assert.equal(summary.duplicateInCsv, 1);
  assert.equal(summary.invalidRows, 0);
  assert.equal(summary.generatedIdsCount, 1);

  assert.equal(stagedRecords[0].incId, 'INC-202');
  assert.equal(stagedRecords[0].category, 'Sponsorship');
  assert.equal(stagedRecords[0].subCategory, 'Gold');
  assert.equal(stagedRecords[0].status, 'Pending');
  assert.equal(stagedRecords[0].puja, 'Durga Puja');
  assert.equal(stagedRecords[0].paymentMode, 'Check');
  assert.equal(stagedRecords[0].notes, 'Check mailed');

  assert.match(stagedRecords[1].incId, /^INC-/);
  assert.equal(stagedRecords[1].status, 'Draft');
  assert.equal(stagedRecords[1].amount, 125);
});

test('Anandamela.csv with year-less dates (11-Oct) parses and stages all 6 rows with auto-generated Inc_IDs', async () => {
  const { parseCsvText } = await import('../src/utils/csvParser.ts');
  const csvText = [
    'Date,Amount,Category,Sub Category,Description,Status,Puja,Payment Mode',
    '11-Oct,9518,Anandamela,Food,Anandamela Sales,Paid,Durga,Cash',
    '11-Oct,12282,Anandamela,Food,Anandamela Sales,Paid,Durga,Card',
    '11-Oct,400,Anandamela,Food,Anandamela Sales,Paid,Durga,Check',
    '11-Oct,1626,Anandamela,GiftStore,Gift Store during Ananda Mela,Paid,Durga,Cash',
    '11-Oct,1350,Anandamela,GiftStore,Gift Store during Ananda Mela,Paid,Durga,Card',
    '11-Oct,415,Anandamela,GiftStore,Gift Store during Ananda Mela,Paid,Durga,Check',
  ].join('\r\n');

  const { headers, rows } = parseCsvText(csvText);
  const detected = detectIncomeCsvMapping(headers);
  assert.equal(detected.status, 'ready');

  const { stagedRecords, summary } = processIncomeCsvs(
    [
      {
        id: 'anandamela-1',
        fileName: 'Anandamela.csv',
        headers,
        rows,
        mapping: detected.mapping,
        mappingStatus: detected.status,
      },
    ],
    new Set<string>(),
    INCOME_LOOKUPS
  );

  assert.equal(summary.totalRawRows, 6);
  assert.equal(summary.invalidRows, 0);
  assert.equal(summary.readyToAppend, 6);
  assert.equal(summary.generatedIdsCount, 6);
  assert.equal(stagedRecords.length, 6);
  assert.match(stagedRecords[0].date, /^\d{4}-10-11$/);
  assert.equal(stagedRecords[0].amount, 9518);
  assert.equal(stagedRecords[0].category, 'Anandamela');
  assert.equal(stagedRecords[0].subCategory, 'Food');
  assert.equal(stagedRecords[0].paymentMode, 'Cash');
  assert.equal(new Set(stagedRecords.map((r) => r.incId)).size, 6);
});

test('Bank Income reconciliation matches Income_Ledger and supports 1:N commit & unlink plans', () => {
  const bankEntry = {
    tab: 'Puja' as const,
    tx: makeBankIncomeTx({
      uniqueId: 'BANK-INC-1',
      date: '2026-10-12',
      amount: 500,
      source: 'Zelle',
      description: 'Zelle credit Durga Puja chanda',
      sheetRowNumber: 5,
    }),
  };

  const incExact = makeIncome({
    incId: 'INC-500',
    date: '2026-10-12',
    amount: 500,
    category: 'Donations',
    paymentMode: 'Zelle',
    sheetRowNumber: 3,
  });

  const analysis = findIncomeMatches([bankEntry], [incExact], 3, []);
  assert.equal(analysis.matches.length, 1);
  assert.equal(analysis.matches[0].income.incId, 'INC-500');
  assert.equal(analysis.matches[0].resultingBankTargetId, 'INC-500');
  assert.equal(analysis.matches[0].resultingBankIsRecon, 'Yes');
  assert.equal(analysis.matches[0].resultingBankCategory, 'Donations');
  assert.equal(analysis.matches[0].resultingIncomeReconSource, 'Puja Bank');
  assert.equal(analysis.matches[0].resultingIncomeReconId, 'BANK-INC-1');
  assert.equal(analysis.matches[0].resultingIncomeIsRecon, 'Yes');

  // 1 Bank deposit ($500) split across 2 Income_Ledger rows ($300 + $200)
  const incA = makeIncome({
    incId: 'INC-A',
    amount: 300,
    category: 'Donations',
    sheetRowNumber: 4,
  });
  const incB = makeIncome({
    incId: 'INC-B',
    amount: 200,
    category: 'Donations',
    sheetRowNumber: 5,
  });

  const commitPlan = planCommitReconLinks(
    [
      {
        bankTab: 'Puja',
        bankUniqueId: 'BANK-INC-1',
        targetType: 'Income',
        targetId: 'INC-A',
        allocatedAmount: 300,
        category: 'Donations',
      },
      {
        bankTab: 'Puja',
        bankUniqueId: 'BANK-INC-1',
        targetType: 'Income',
        targetId: 'INC-B',
        allocatedAmount: 200,
        category: 'Donations',
      },
    ],
    [],
    [bankEntry],
    [],
    [incA, incB]
  );

  assert.equal(commitPlan.valid, true);
  assert.equal(commitPlan.linksToAppend.length, 2);
  assert.equal(commitPlan.bankUpdatesByTab.Puja.length, 1);
  assert.equal(commitPlan.bankUpdatesByTab.Puja[0].isRecon, 'Yes');
  assert.equal(commitPlan.bankUpdatesByTab.Puja[0].targetId, 'INC-A, INC-B');
  assert.equal(commitPlan.bankUpdatesByTab.Puja[0].category, 'Donations');
  assert.equal(commitPlan.incomeUpdates.length, 2);
  assert.equal(commitPlan.incomeUpdates[0].isRecon, 'Yes');
  assert.equal(commitPlan.incomeUpdates[0].reconSource, 'Puja Bank');
  assert.equal(commitPlan.incomeUpdates[0].reconSourceId, 'BANK-INC-1');

  // Unlink one of the two links -> Bank becomes partially reconciled (Is_Recon = No), remaining INC-B stays Yes
  const firstLink = { ...commitPlan.nextEffectiveLinks[0], sheetRowNumber: 2 };
  const secondLink = { ...commitPlan.nextEffectiveLinks[1], sheetRowNumber: 3 };
  const unlinkPlan = planUnlinkReconLink(
    firstLink,
    [firstLink, secondLink],
    [
      {
        tab: 'Puja',
        tx: {
          ...bankEntry.tx,
          targetId: 'INC-A, INC-B',
          isRecon: 'Yes',
          category: 'Donations',
        },
      },
    ],
    [],
    [
      { ...incA, reconSource: 'Puja Bank', reconSourceId: 'BANK-INC-1', isRecon: 'Yes' },
      { ...incB, reconSource: 'Puja Bank', reconSourceId: 'BANK-INC-1', isRecon: 'Yes' },
    ]
  );

  assert.deepEqual(unlinkPlan.rowNumbersToDelete, [2]);
  assert.equal(unlinkPlan.bankUpdatesByTab.Puja[0].targetId, 'INC-B');
  assert.equal(unlinkPlan.bankUpdatesByTab.Puja[0].isRecon, 'No');
  assert.equal(unlinkPlan.incomeUpdates.length, 1);
  assert.equal(unlinkPlan.incomeUpdates[0].sheetRowNumber, 4);
  assert.equal(unlinkPlan.incomeUpdates[0].reconSourceId, '');
  assert.equal(unlinkPlan.incomeUpdates[0].isRecon, 'No');
});

test('AI Chatbot snapshot, dashboard analytics, and SQLite engine include income_ledger and bank income', async () => {
  const incomes: IncomeRecord[] = [
    makeIncome({
      incId: 'INC-1',
      amount: 500,
      category: 'Donations',
      subCategory: 'Chanda',
      puja: 'Durga Puja',
      reconSource: 'Zelle',
      reconSourceId: 'B-INC-1',
      isRecon: 'Yes',
    }),
    makeIncome({
      incId: 'INC-2',
      amount: 250,
      category: 'Sponsorship',
      subCategory: 'Gold',
      puja: 'Regular',
      reconSource: '',
      reconSourceId: '',
      isRecon: 'No',
    }),
  ];

  const bankPuja = [
    makeBankIncomeTx({
      uniqueId: 'B-INC-1',
      amount: 500,
      targetId: 'INC-1',
      isRecon: 'Yes',
      category: 'Donations',
    }),
  ];
  const bankRegular = [
    makeBankIncomeTx({
      uniqueId: 'B-INC-2',
      amount: 300,
      source: 'Stripe',
      targetId: '',
      isRecon: 'No',
      category: '',
    }),
  ];

  const incomeBudgets: CategoryBudgetRecord[] = [
    { category: 'Donations', budgetCents: 40000, budgetUsd: 400 },
    { category: 'Sponsorship', budgetCents: 35000, budgetUsd: 350 },
    { category: 'Tickets', budgetCents: 15000, budgetUsd: 150 },
  ];

  const snapshot = buildLedgerSnapshot(
    [],
    EXPENSE_LOOKUPS,
    bankPuja,
    bankRegular,
    DEFAULT_FILTERS,
    [],
    incomes,
    INCOME_LOOKUPS,
    incomeBudgets
  );

  const analytics = computeDashboardAnalytics(snapshot, DEFAULT_FILTERS);
  assert.equal(analytics.kpis.incomeCount, 2);
  assert.equal(analytics.kpis.incomeTotalUsd, 750);
  assert.equal(analytics.kpis.incomeLinkedCount, 1);
  assert.equal(analytics.kpis.incomeLinkedUsd, 500);
  assert.equal(analytics.kpis.incomeUnlinkedCount, 1);
  assert.equal(analytics.kpis.incomeUnlinkedUsd, 250);

  assert.equal(analytics.kpis.bankIncomeCount, 2);
  assert.equal(analytics.kpis.bankIncomeTotalUsd, 800);
  assert.equal(analytics.kpis.bankPujaIncomeUsd, 500);
  assert.equal(analytics.kpis.bankRegularIncomeUsd, 300);
  assert.equal(analytics.kpis.bankIncomeUnlinkedCount, 1);
  assert.equal(analytics.kpis.bankIncomeUnlinkedUsd, 300);

  // Category-Wise Income Comparison (blank-category Bank Income row B-INC-2 excluded; budgeted-only Tickets included)
  assert.equal(analytics.incomeCategoryBreakdown.length, 3);
  // Donations: Actual $500 vs Budget $400 -> Over/Under = +$100 (exceeded target)
  assert.equal(analytics.incomeCategoryBreakdown[0].category, 'Donations');
  assert.equal(analytics.incomeCategoryBreakdown[0].budgetUsd, 400);
  assert.equal(analytics.incomeCategoryBreakdown[0].totalUsd, 500);
  assert.equal(analytics.incomeCategoryBreakdown[0].overUnderUsd, 100);
  assert.equal(analytics.incomeCategoryBreakdown[0].bankTotalUsd, 500);
  assert.equal(analytics.incomeCategoryBreakdown[0].varianceUsd, 0);
  assert.equal(analytics.incomeCategoryBreakdown[0].subCategories.length, 1);
  assert.equal(analytics.incomeCategoryBreakdown[0].subCategories[0].subCategory, 'Chanda');
  // Sponsorship: Actual $250 vs Budget $350 -> Over/Under = -$100 (shortfall)
  assert.equal(analytics.incomeCategoryBreakdown[1].category, 'Sponsorship');
  assert.equal(analytics.incomeCategoryBreakdown[1].budgetUsd, 350);
  assert.equal(analytics.incomeCategoryBreakdown[1].totalUsd, 250);
  assert.equal(analytics.incomeCategoryBreakdown[1].overUnderUsd, -100);
  assert.equal(analytics.incomeCategoryBreakdown[1].bankTotalUsd, 0);
  assert.equal(analytics.incomeCategoryBreakdown[1].varianceUsd, 250);
  // Tickets: Budgeted $150 with $0 actual -> Over/Under = -$150
  assert.equal(analytics.incomeCategoryBreakdown[2].category, 'Tickets');
  assert.equal(analytics.incomeCategoryBreakdown[2].budgetUsd, 150);
  assert.equal(analytics.incomeCategoryBreakdown[2].totalUsd, 0);
  assert.equal(analytics.incomeCategoryBreakdown[2].overUnderUsd, -150);

  const csvRows = buildIncomeCategoryComparisonCsvRows(analytics.incomeCategoryBreakdown);
  assert.equal(csvRows.length, 4);
  assert.equal(csvRows[0].Category, 'Donations');
  assert.equal(csvRows[0].Budget, '400.00');
  assert.equal(csvRows[0]['Over \\ Under'], '100.00');
  assert.equal(csvRows[0]['Income Ledger'], '500.00');
  assert.equal(csvRows[0]['Bank Ledger'], '500.00');
  assert.equal(csvRows[0]['Diff (Inc - Bank)'], '0.00');
  assert.equal(csvRows[3].Category, 'Total (3 categories)');
  assert.equal(csvRows[3].Budget, '900.00');
  assert.equal(csvRows[3]['Over \\ Under'], '-150.00');
  assert.equal(csvRows[3]['Income Ledger'], '750.00');
  assert.equal(csvRows[3]['Bank Ledger'], '500.00');
  assert.equal(csvRows[3]['Diff (Inc - Bank)'], '250.00');

  const sqlRes = await runReadOnlySqlOnSnapshot(
    snapshot,
    `SELECT i.inc_id, i.category, ROUND(i.amount_cents / 100.0, 2) AS inc_usd, b.unique_id AS bank_id, ib.budget_usd
     FROM income_ledger i
     LEFT JOIN bank_ledger b
       ON b.transaction_type = 'Income' AND b.unique_id = i.recon_source_id
     LEFT JOIN income_category_budgets ib
       ON LOWER(ib.category) = LOWER(i.category)
     ORDER BY i.inc_id`,
    'Join income_ledger with bank_ledger income rows and income_category_budgets'
  );

  assert.equal(sqlRes.audit.error, undefined);
  assert.equal(sqlRes.rows.length, 2);
  assert.equal(sqlRes.rows[0].inc_id, 'INC-1');
  assert.equal(sqlRes.rows[0].bank_id, 'B-INC-1');
  assert.equal(sqlRes.rows[0].budget_usd, 400);
  assert.equal(sqlRes.rows[1].inc_id, 'INC-2');
  assert.equal(sqlRes.rows[1].bank_id, '');
  assert.equal(sqlRes.rows[1].budget_usd, 350);
});
