import test from 'node:test';
import assert from 'node:assert/strict';
import type { AmazonOrderRecord } from '../src/types/amazon.ts';
import {
  computeAmazonCardSummaries,
  resolveAmazonCardGroup,
} from '../src/utils/amazonCardSummary.ts';

function makeOrder(overrides: Partial<AmazonOrderRecord> = {}): AmazonOrderRecord {
  return {
    rowKey: `row-${Math.random().toString(36).slice(2, 8)}`,
    uniqueId: '123456789012',
    duplicateKey: 'dup-key',
    orderNumber: '113-1111111-1111111',
    orderDate: '2026-10-05',
    quantity: 1,
    itemDescription: 'Pooja Supplies',
    itemPrice: 25,
    total: 25,
    shippedTo: 'Temple',
    paymentMethod: 'Debit ... 9130',
    status: 'Delivered',
    isRecon: 'No',
    category: 'Puja',
    expId: '',
    bankId: '',
    sourceOrigin: 'sheet',
    isDuplicate: false,
    ...overrides,
  };
}

test('resolveAmazonCardGroup normalizes debit cards, explicit CARD codes, gift cards, and blank methods', () => {
  assert.deepEqual(resolveAmazonCardGroup('Debit ... 9130'), {
    key: 'CARD9130',
    label: 'CARD9130',
    kind: 'card',
  });
  assert.deepEqual(resolveAmazonCardGroup('Wells Fargo Business Debit ending in 7574'), {
    key: 'CARD7574',
    label: 'CARD7574',
    kind: 'card',
  });
  assert.deepEqual(resolveAmazonCardGroup('CARD9639'), {
    key: 'CARD9639',
    label: 'CARD9639',
    kind: 'card',
  });
  assert.deepEqual(resolveAmazonCardGroup('Visa •••• 8654'), {
    key: 'CARD8654',
    label: 'CARD8654',
    kind: 'card',
  });
  assert.deepEqual(resolveAmazonCardGroup('Amazon Gift Card'), {
    key: 'GiftCard',
    label: 'GiftCard',
    kind: 'giftcard',
  });
  assert.deepEqual(resolveAmazonCardGroup('GiftCard'), {
    key: 'GiftCard',
    label: 'GiftCard',
    kind: 'giftcard',
  });
  assert.deepEqual(resolveAmazonCardGroup(''), {
    key: 'Unspecified',
    label: 'Unspecified',
    kind: 'unspecified',
  });
});

test('computeAmazonCardSummaries aggregates total expense, transactions, bank recon, and expense recon per card', () => {
  const records: AmazonOrderRecord[] = [
    // CARD9130: 2 active items ($100.50 + $49.50 = $150.00), 1 returned ($20.00), 1 duplicate skipped
    makeOrder({
      orderNumber: '113-0000001-0000001',
      paymentMethod: 'Debit ... 9130',
      total: 100.5,
      bankId: 'BANK-01',
      isRecon: 'Yes',
      expId: 'EXP-01',
    }),
    makeOrder({
      orderNumber: '113-0000001-0000001',
      paymentMethod: 'CARD9130',
      total: 49.5,
      bankId: 'BANK-01',
      isRecon: 'Yes',
      expId: '',
    }),
    makeOrder({
      orderNumber: '113-0000002-0000002',
      paymentMethod: 'Debit ... 9130',
      total: 20,
      status: 'Returned',
      bankId: '',
      expId: 'EXP-02',
    }),
    makeOrder({
      orderNumber: '113-0000001-0000001',
      paymentMethod: 'Debit ... 9130',
      total: 100.5,
      isDuplicate: true,
    }),

    // CARD7574: 1 item ($220.00), expense reconciled only
    makeOrder({
      orderNumber: '113-0000003-0000003',
      paymentMethod: 'Wells Fargo Business Debit ending in 7574',
      total: 220,
      bankId: '',
      expId: 'EXP-03',
    }),

    // GiftCard: 1 item ($45.25), itemPrice fallback when total is null
    makeOrder({
      orderNumber: '113-0000004-0000004',
      paymentMethod: 'Amazon Gift Card',
      quantity: 2,
      itemPrice: 22.625,
      total: null,
      bankId: '',
      expId: 'EXP-04',
    }),

    // Blank payment method -> Unspecified (sorted last even if higher spend)
    makeOrder({
      orderNumber: '113-0000005-0000005',
      paymentMethod: '',
      total: 500,
    }),
  ];

  const summaries = computeAmazonCardSummaries(records);
  assert.deepEqual(
    summaries.map((s) => s.label),
    ['CARD7574', 'CARD9130', 'GiftCard', 'Unspecified']
  );

  const card7574 = summaries[0];
  assert.equal(card7574.totalExpense, 220);
  assert.equal(card7574.transactionCount, 1);
  assert.equal(card7574.bankReconciledCount, 0);
  assert.equal(card7574.bankReconciledExpense, 0);
  assert.equal(card7574.expenseReconciledCount, 1);
  assert.equal(card7574.expenseReconciledExpense, 220);

  const card9130 = summaries[1];
  assert.equal(card9130.totalExpense, 150);
  assert.equal(card9130.returnIncome, 20);
  assert.equal(card9130.transactionCount, 3);
  assert.equal(card9130.distinctOrderCount, 2);
  assert.equal(card9130.bankReconciledCount, 2);
  assert.equal(card9130.bankReconciledExpense, 150);
  assert.equal(card9130.expenseReconciledCount, 2);
  assert.equal(card9130.expenseReconciledExpense, 100.5);

  const giftCard = summaries[2];
  assert.equal(giftCard.totalExpense, 45.25);
  assert.equal(giftCard.transactionCount, 1);
  assert.equal(giftCard.bankReconciledCount, 0);
  assert.equal(giftCard.expenseReconciledCount, 1);
  assert.equal(giftCard.expenseReconciledExpense, 45.25);

  const unspecified = summaries[3];
  assert.equal(unspecified.totalExpense, 500);
  assert.equal(unspecified.transactionCount, 1);
});
