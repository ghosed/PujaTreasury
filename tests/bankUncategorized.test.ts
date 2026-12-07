import assert from 'node:assert/strict';
import test from 'node:test';
import { NormalizedTransaction, UploadedStatement } from '../src/types/statement.ts';
import {
  findBankRuleBackfillUpdates,
  isUncategorizedCategory,
  normalizeBankExpenseCategory,
  processStatements,
  UNCATEGORIZED_CATEGORY_LABEL,
} from '../src/utils/statementProcessor.ts';

test('normalizeBankExpenseCategory leaves blank categories empty and strips Uncategorized', () => {
  assert.equal(normalizeBankExpenseCategory('Expense', ''), '');
  assert.equal(normalizeBankExpenseCategory('Expense', '   '), '');
  assert.equal(normalizeBankExpenseCategory('Expense', UNCATEGORIZED_CATEGORY_LABEL), '');
  assert.equal(normalizeBankExpenseCategory('Expense', 'uncategorized'), '');
  assert.equal(normalizeBankExpenseCategory('Expense', 'Food'), 'Food');
  assert.equal(normalizeBankExpenseCategory('Income', ''), '');
  assert.equal(normalizeBankExpenseCategory('Income', 'Uncategorized'), '');
  assert.equal(normalizeBankExpenseCategory('Income', 'Donations'), 'Donations');
  assert.equal(isUncategorizedCategory('Uncategorized'), true);
  assert.equal(isUncategorizedCategory('  uncategorized '), true);
  assert.equal(isUncategorizedCategory(''), false);
  assert.equal(isUncategorizedCategory('Food'), false);
});

test('processStatements leaves new Bank Expense and Income categories blank', async () => {
  const stmt: UploadedStatement = {
    id: 'stmt-1',
    fileName: 'wells-fargo.csv',
    fileSize: 120,
    rawHeaders: ['Date', 'Amount', 'Description'],
    rawRows: [
      { Date: '2026-11-15', Amount: '-45.50', Description: 'HOME DEPOT #1234' },
      { Date: '2026-11-16', Amount: '250.00', Description: 'ZELLE PAYMENT FROM DONOR' },
    ],
    skippedPreambleLines: 0,
    mappingStatus: 'auto',
    mapping: {
      dateCol: 'Date',
      descriptionCol: 'Description',
      amountMode: 'single',
      amountCol: 'Amount',
      debitCol: '',
      creditCol: '',
      checkCol: '',
    },
  };

  const res = await processStatements([stmt], {}, new Set(), new Set());
  assert.equal(res.transactions.length, 2);
  assert.equal(res.transactions[0].transactionType, 'Expense');
  assert.equal(res.transactions[0].category, '');
  assert.equal(res.transactions[1].transactionType, 'Income');
  assert.equal(res.transactions[1].category, '');
});

test('findBankRuleBackfillUpdates clears existing Uncategorized Bank rows to blank without touching blank or categorized rows', () => {
  const base: Omit<
    NormalizedTransaction,
    'uniqueId' | 'rowKey' | 'flagKey' | 'transactionType' | 'amount' | 'amountCents' | 'category' | 'sheetRowNumber'
  > = {
    date: '2026-11-10',
    description: 'DIRECT PAY VENDOR',
    referenceNumber: '',
    source: 'Direct Pay',
    sourceFile: 'Google Sheet (Regular)',
    occurrenceIndex: 1,
    reviewStatus: 'ok',
    syncStatus: 'already-in-sheet',
    notes: '',
  };

  const rows: NormalizedTransaction[] = [
    {
      ...base,
      rowKey: 'r1',
      flagKey: 'f1',
      uniqueId: 'U1',
      transactionType: 'Expense',
      amount: -100,
      amountCents: -10000,
      category: 'Uncategorized',
      sheetRowNumber: 2,
    },
    {
      ...base,
      rowKey: 'r2',
      flagKey: 'f2',
      uniqueId: 'U2',
      transactionType: 'Expense',
      amount: -50,
      amountCents: -5000,
      category: 'Food',
      sheetRowNumber: 3,
    },
    {
      ...base,
      rowKey: 'r3',
      flagKey: 'f3',
      uniqueId: 'U3',
      transactionType: 'Expense',
      amount: -75,
      amountCents: -7500,
      category: '',
      sheetRowNumber: 4,
    },
    {
      ...base,
      rowKey: 'r4',
      flagKey: 'f4',
      uniqueId: 'U4',
      transactionType: 'Income',
      amount: 200,
      amountCents: 20000,
      category: '',
      sheetRowNumber: 5,
    },
  ];

  const updates = findBankRuleBackfillUpdates(rows);
  assert.deepEqual(updates, [{ sheetRowNumber: 2, category: '' }]);
});
