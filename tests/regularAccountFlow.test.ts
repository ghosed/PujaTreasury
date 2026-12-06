import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  categorizeSource,
  extractNotes,
  extractReferenceNumber,
  findBankRuleBackfillUpdates,
  processStatements,
  UNCATEGORIZED_CATEGORY_LABEL,
} from '../src/utils/statementProcessor.ts';
import { inspectBankSheetRows, SHEET_HEADERS } from '../src/services/googleSheets.ts';
import { findExpenseMatches, findLinkedSyncUpdates } from '../src/utils/reconciler.ts';
import { formatBankReconSource } from '../src/utils/reconAllocations.ts';
import { matchAmazonOrdersWithBank } from '../src/utils/amazonExpenseRecon.ts';
import type { NormalizedTransaction, UploadedStatement } from '../src/types/statement.ts';
import type { ExpenseRecord } from '../src/types/expense.ts';
import type { AmazonOrderRecord } from '../src/types/amazon.ts';

describe('Regular Account First-Time Upload, Sync & Reconciliation Rules', () => {
  it('supports any 4-digit debit card (CARD9639, CARD8654, CARD9130, CARD7574) for Source, Reference #, and Notes', () => {
    const costcoDesc =
      'PURCHASE AUTHORIZED ON 04/12 COSTCO WHSE #1234 HOUSTON TX S466310066835954 CARD 9639';
    assert.equal(categorizeSource(costcoDesc), 'CARD9639');
    assert.equal(extractReferenceNumber(costcoDesc, undefined, 'CARD9639'), 'S466310066835954');
    assert.equal(extractNotes(costcoDesc, 'CARD9639'), 'COSTCO WHSE');

    const amazonDesc =
      'PURCHASE AUTHORIZED ON 04/15 AMZN Mktp US*1A2B3C4D5 Amzn.com/bill WA P586269825040169 CARD 8654';
    assert.equal(categorizeSource(amazonDesc), 'CARD8654');
    assert.equal(extractReferenceNumber(amazonDesc, undefined, 'CARD8654'), 'P586269825040169');
    assert.equal(extractNotes(amazonDesc, 'CARD8654'), 'Amazon');

    const homeDepotDesc =
      'PURCHASE AUTHORIZED ON 04/16 THE HOME DEPOT #0580 KATY TX S998877665544332 CARD 9639';
    assert.equal(categorizeSource(homeDepotDesc), 'CARD9639');
    assert.equal(extractReferenceNumber(homeDepotDesc, undefined, 'CARD9639'), 'S998877665544332');
    assert.equal(extractNotes(homeDepotDesc, 'CARD9639'), 'Home Depot');

    // Existing Puja cards continue working identically
    const pujaCardDesc =
      'PURCHASE AUTHORIZED ON 04/10 TRADER JOES #421 HOUSTON TX P112233445566778 CARD 9130';
    assert.equal(categorizeSource(pujaCardDesc), 'CARD9130');
    assert.equal(extractReferenceNumber(pujaCardDesc, undefined, 'CARD9130'), 'P112233445566778');
    assert.equal(extractNotes(pujaCardDesc, 'CARD9130'), 'TRADER JOES');
  });

  it('backfills Source, Reference #, Notes, and Uncategorized Category for Regular debit card rows', () => {
    const legacyRow: NormalizedTransaction = {
      rowKey: 'sheet-Regular-1-REG1',
      flagKey: 'REG1',
      uniqueId: 'REG1',
      date: '2026-04-12',
      amount: -84.25,
      amountCents: -8425,
      transactionType: 'Expense',
      description:
        'PURCHASE AUTHORIZED ON 04/12 COSTCO WHSE #1234 HOUSTON TX S466310066835954 CARD 9639',
      referenceNumber: '',
      source: 'Other',
      sourceFile: 'Google Sheet (Regular)',
      occurrenceIndex: 1,
      reviewStatus: 'ok',
      syncStatus: 'already-in-sheet',
      isRecon: 'No',
      category: '',
      notes: '',
      sheetRowNumber: 2,
    };

    const patches = findBankRuleBackfillUpdates([legacyRow], []);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].source, 'CARD9639');
    assert.equal(patches[0].referenceNumber, 'S466310066835954');
    assert.equal(patches[0].notes, 'COSTCO WHSE');
    assert.equal(patches[0].category, UNCATEGORIZED_CATEGORY_LABEL);
  });

  it('inspectBankSheetRows handles empty, header-only, legacy, alternate-header, and stray-partial Regular tabs cleanly', () => {
    // 1. Completely empty Regular tab
    const emptyRes = inspectBankSheetRows([]);
    assert.equal(emptyRes.hasHeaderRow, false);
    assert.equal(emptyRes.needsHeader, true);
    assert.equal(emptyRes.writeHeaderAtRow1, false);
    assert.equal(emptyRes.existingIds.size, 0);

    // 2. Pre-created Regular tab with full 11 canonical headers and zero rows
    const fullHeaderRes = inspectBankSheetRows([[...SHEET_HEADERS]]);
    assert.equal(fullHeaderRes.hasHeaderRow, true);
    assert.equal(fullHeaderRes.needsHeader, false);
    assert.equal(fullHeaderRes.layout.hasTargetIdHeader, true);
    assert.equal(fullHeaderRes.layout.hasIsReconHeader, true);
    assert.equal(fullHeaderRes.layout.hasCategoryHeader, true);
    assert.equal(fullHeaderRes.layout.hasNotesHeader, true);

    // 3. Pre-created Regular tab with 7 legacy headers (missing Target ID..Notes)
    const legacyHeaderRes = inspectBankSheetRows([
      ['Unique ID', 'Date', 'Amount', 'Transaction Type', 'Description', 'Reference #', 'Source'],
    ]);
    assert.equal(legacyHeaderRes.hasHeaderRow, true);
    assert.equal(legacyHeaderRes.needsHeader, false);
    assert.equal(legacyHeaderRes.layout.hasTargetIdHeader, false);
    assert.equal(legacyHeaderRes.layout.hasIsReconHeader, false);
    assert.equal(legacyHeaderRes.layout.hasCategoryHeader, false);
    assert.equal(legacyHeaderRes.layout.hasNotesHeader, false);

    // 4. Stray partial H1:K1 headers on an otherwise empty Regular tab -> repairs Row 1 via PUT
    const strayPartialRes = inspectBankSheetRows([
      ['', '', '', '', '', '', '', 'Target ID', 'Is_Recon', 'Category', 'Notes'],
    ]);
    assert.equal(strayPartialRes.hasHeaderRow, false);
    assert.equal(strayPartialRes.needsHeader, true);
    assert.equal(strayPartialRes.writeHeaderAtRow1, true);
  });

  it('normalizes a first-time Regular CSV and reconciles with Expense_Ledger and Amazon_Ledger identically to Puja', async () => {
    const stmt: UploadedStatement = {
      id: 'reg-csv-1',
      fileName: 'WellsFargo_Regular_Apr2026.csv',
      fileSize: 512,
      rawHeaders: ['Date', 'Amount', 'Star', 'Check', 'Description'],
      rawRows: [
        {
          Date: '04/15/2026',
          Amount: '-64.50',
          Star: '*',
          Check: '',
          Description:
            'PURCHASE AUTHORIZED ON 04/15 AMZN Mktp US*1A2B3C4D5 Amzn.com/bill WA P586269825040169 CARD 9639',
        },
        {
          Date: '04/16/2026',
          Amount: '500.00',
          Star: '*',
          Check: '',
          Description: 'ZELLE FROM MEMBER DONATION CONF# ZEL998877',
        },
      ],
      skippedPreambleLines: 0,
      mapping: {
        dateCol: 'Date',
        descriptionCol: 'Description',
        amountMode: 'single',
        amountCol: 'Amount',
        debitCol: '',
        creditCol: '',
        checkCol: 'Check',
      },
      mappingStatus: 'auto',
    };

    const { transactions, summary } = await processStatements(
      [stmt],
      {},
      new Set(),
      new Set()
    );

    assert.equal(summary.readyToSync, 2);
    const amazonBankTx = transactions.find((t) => t.transactionType === 'Expense')!;
    const incomeBankTx = transactions.find((t) => t.transactionType === 'Income')!;

    assert.equal(amazonBankTx.source, 'CARD9639');
    assert.equal(amazonBankTx.referenceNumber, 'P586269825040169');
    assert.equal(amazonBankTx.notes, 'Amazon');
    assert.equal(amazonBankTx.category, UNCATEGORIZED_CATEGORY_LABEL);
    assert.equal(incomeBankTx.source, 'Zelle');
    assert.equal(incomeBankTx.category, '');

    // Simulate rows persisted to Regular tab (receiving sheetRowNumbers)
    const persistedAmazonBankTx: NormalizedTransaction = {
      ...amazonBankTx,
      sheetRowNumber: 2,
      syncStatus: 'already-in-sheet',
    };

    // 1) Bank <-> Expense reconciliation on Regular tab
    const regularExpense: ExpenseRecord = {
      expId: 'EXP-REG-001',
      date: '2026-04-15',
      category: 'Supplies',
      subCategory: 'Temple',
      amount: 64.5,
      puja: 'Regular',
      paymentMode: 'Debit Card',
      status: 'Paid',
      description: 'Amazon temple supplies',
      reconSource: '',
      reconSourceId: '',
      isRecon: 'No',
      sheetRowNumber: 5,
      sourceOrigin: 'sheet',
    };

    const reconResult = findExpenseMatches(
      [{ tab: 'Regular', tx: persistedAmazonBankTx }],
      [regularExpense],
      0,
      []
    );
    assert.equal(reconResult.matches.length, 1);
    assert.equal(reconResult.matches[0].bankTab, 'Regular');
    assert.equal(reconResult.matches[0].resultingBankTargetId, 'EXP-REG-001');
    assert.equal(reconResult.matches[0].resultingBankIsRecon, 'Yes');
    assert.equal(reconResult.matches[0].resultingBankCategory, 'Supplies');
    assert.equal(reconResult.matches[0].needsExpenseReconSourceUpdate, true);
    assert.equal(reconResult.matches[0].resultingExpenseReconSource, 'Regular Bank');

    // 2) Amazon_Ledger <-> Regular Bank tab reconciliation
    const amazonOrder: AmazonOrderRecord = {
      rowKey: 'amz-1',
      uniqueId: 'AMZ-UID-1',
      duplicateKey: '113-1111111-2222222::incense',
      orderNumber: '113-1111111-2222222',
      orderDate: '2026-04-15',
      itemDescription: 'Incense and lamp oil',
      category: 'Supplies',
      quantity: 1,
      itemPrice: 64.5,
      total: 64.5,
      shippedTo: 'Temple',
      paymentMethod: 'CARD9639',
      status: 'Delivered',
      expId: '',
      bankId: '',
      isRecon: 'No',
      sourceOrigin: 'sheet',
      sheetRowNumber: 2,
      isDuplicate: false,
    };

    const amazonBankRecon = matchAmazonOrdersWithBank(
      [amazonOrder],
      [{ ...persistedAmazonBankTx, accountTab: 'Regular' }]
    );
    assert.equal(amazonBankRecon.matchedOrders.length, 1);
    assert.equal(amazonBankRecon.matchedOrders[0].accountTab, 'Regular');
    assert.equal(amazonBankRecon.matchedOrders[0].bankId, persistedAmazonBankTx.uniqueId);
    assert.equal(amazonBankRecon.rowUpdates[0].isRecon, 'Yes');
  });

  it('formats Recon Source cleanly and auto-backfills existing Puja reconciled Expense rows with blank Recon Source', () => {
    assert.equal(formatBankReconSource(['Puja']), 'Puja Bank');
    assert.equal(formatBankReconSource(['Regular']), 'Regular Bank');
    assert.equal(formatBankReconSource(['Regular', 'Puja']), 'Puja Bank, Regular Bank');
    assert.equal(formatBankReconSource(['Puja', 'Puja']), 'Puja Bank');
    assert.equal(formatBankReconSource([]), '');

    const existingPujaBankTx: NormalizedTransaction = {
      rowKey: 'sheet-Puja-2-PUJ-001',
      flagKey: 'PUJ-001',
      uniqueId: 'PUJ-001',
      date: '2026-03-10',
      amount: -120,
      amountCents: -12000,
      transactionType: 'Expense',
      description: 'PURCHASE AUTHORIZED ON 03/10 COSTCO CARD 9130',
      referenceNumber: 'S12345',
      source: 'CARD9130',
      sourceFile: 'Google Sheet (Puja)',
      occurrenceIndex: 1,
      reviewStatus: 'ok',
      syncStatus: 'already-in-sheet',
      targetId: 'EXP-PUJA-001',
      isRecon: 'Yes',
      category: 'Food',
      notes: 'COSTCO',
      sheetRowNumber: 2,
    };

    const existingPujaExpenseBlankReconSource: ExpenseRecord = {
      expId: 'EXP-PUJA-001',
      date: '2026-03-10',
      category: 'Food',
      subCategory: 'Prasad',
      amount: 120,
      puja: 'Navaratri',
      paymentMode: 'Debit Card',
      status: 'Paid',
      description: 'Costco Prasad items',
      reconSource: '',
      reconSourceId: 'PUJ-001',
      isRecon: 'Yes',
      sheetRowNumber: 12,
      sourceOrigin: 'sheet',
    };

    const syncPlan = findLinkedSyncUpdates(
      [{ tab: 'Puja', tx: existingPujaBankTx }],
      [existingPujaExpenseBlankReconSource],
      []
    );
    assert.equal(syncPlan.bankUpdatesByTab.Puja.length, 0);
    assert.deepEqual(syncPlan.expenseUpdates, [
      {
        sheetRowNumber: 12,
        reconSource: 'Puja Bank',
      },
    ]);
  });
});
