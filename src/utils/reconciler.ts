import { ExpenseRecord } from '../types/expense';
import { IncomeRecord } from '../types/income';
import { ReconLink } from '../types/reconciliation';
import { AccountType, NormalizedTransaction } from '../types/statement';
import {
  bankEntryKey,
  buildEffectiveReconLinks,
  computeBankAllocationMap,
  computeDerivedLedgerSyncPatches,
  computeExpenseAllocationMap,
  computeIncomeAllocationMap,
  expenseRecordKey,
  formatBankReconSource,
  formatIdList,
  fromCents,
  incomeRecordKey,
  MULTIPLE_CATEGORY_LABEL,
  parseIdList,
  RECON_PENNY_TOLERANCE_CENTS,
  toCents,
} from './reconAllocations';

export interface BankLedgerEntry {
  tab: AccountType;
  tx: NormalizedTransaction;
}

export interface ReconciliationMatch {
  matchKey: string;
  bankTab: AccountType;
  bankTx: NormalizedTransaction;
  expense: ExpenseRecord;
  dateDiffDays: number;
  score: number;
  reason: string;
  needsBankTargetIdUpdate: boolean;
  needsBankIsReconUpdate: boolean;
  needsBankCategoryUpdate: boolean;
  needsExpenseReconSourceUpdate?: boolean;
  needsExpenseReconIdUpdate: boolean;
  needsExpenseIsReconUpdate: boolean;
  needsBankUpdate: boolean;
  needsExpenseUpdate: boolean;
  /** Dollar amount matched/allocated by this specific bank<->expense leg */
  matchedAmount?: number;
  /** Full comma-separated Target_ID value for Bank_Ledger after applying this match */
  resultingBankTargetId?: string;
  /** Derived Is_Recon value ('Yes' | 'No') for Bank_Ledger after applying this match */
  resultingBankIsRecon?: 'Yes' | 'No';
  /** Derived Category value (single category or 'Multiple') for Bank_Ledger after applying this match */
  resultingBankCategory?: string;
  /** Derived Recon Source value (e.g. 'Puja Bank', 'Regular Bank', 'Puja Bank, Regular Bank') */
  resultingExpenseReconSource?: string;
  /** Full comma-separated Recon_Source_ID value for Expense_Ledger after applying this match */
  resultingExpenseReconId?: string;
  /** Derived Is_Recon value ('Yes' | 'No') for Expense_Ledger after applying this match */
  resultingExpenseIsRecon?: 'Yes' | 'No';
}

export interface ReconciliationAnalysis {
  bankExpenseCount: number;
  expenseLedgerCount: number;
  alreadyReconciledCount: number;
  matches: ReconciliationMatch[];
  unmatchedBankCount: number;
  unmatchedBankAmount: number;
  unmatchedExpenseCount: number;
  unmatchedExpenseAmount: number;
}

function parseIsoDateToUtcDays(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'payment',
  'purchase',
  'debit',
  'card',
  'check',
  'pos',
  'ach',
  'inc',
  'llc',
  'corp',
  'www',
  'com',
]);

function extractTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const parts = text.toLowerCase().split(/[^a-z0-9]+/);
  for (const part of parts) {
    if (part.length >= 3 && !STOP_WORDS.has(part)) {
      tokens.add(part);
    }
  }
  return tokens;
}

function scoreCandidate(
  bankEntry: BankLedgerEntry,
  expense: ExpenseRecord,
  dateDiffDays: number,
  ignoreDate: boolean,
  isRemainingBalanceMatch: boolean
): { score: number; reason: string } {
  const { tab, tx } = bankEntry;
  let score = ignoreDate ? 100 : 100 - dateDiffDays * 10;
  const reasons: string[] = [];

  if (isRemainingBalanceMatch) {
    reasons.push(
      dateDiffDays === 0
        ? 'Remaining balance · Same date'
        : `Remaining balance (±${dateDiffDays}d)`
    );
  } else if (ignoreDate) {
    reasons.push(
      dateDiffDays === 0 ? 'Exact amount · Same date' : `Exact amount (${dateDiffDays}d apart)`
    );
  } else if (dateDiffDays === 0) {
    reasons.push('Exact date & amount');
  } else {
    reasons.push(`Exact amount (±${dateDiffDays}d)`);
  }

  // Reference / Check number match
  const ref = tx.referenceNumber.trim().toLowerCase();
  const expHaystack =
    `${expense.description} ${expense.paymentMode} ${expense.category} ${expense.subCategory}`.toLowerCase();
  if (ref.length >= 3 && expHaystack.includes(ref)) {
    score += 60;
    reasons.push(`Ref #${tx.referenceNumber}`);
  }

  // Source / Notes / Payment Mode alignment
  const srcLower = tx.source.toLowerCase();
  const notesLower = (tx.notes ?? '').toLowerCase();
  const modeLower = expense.paymentMode.toLowerCase();
  const descLower = expense.description.toLowerCase();

  if (
    (srcLower === 'check' && modeLower.includes('check')) ||
    (srcLower === 'zelle' && (modeLower.includes('zelle') || descLower.includes('zelle'))) ||
    (srcLower === 'cash' && modeLower.includes('cash')) ||
    (srcLower.startsWith('card') &&
      (modeLower.includes('card') ||
        modeLower.includes('credit') ||
        modeLower.includes('debit'))) ||
    ((srcLower === 'amazon' || notesLower === 'amazon') && expHaystack.includes('amazon')) ||
    ((srcLower === 'home depot' || notesLower === 'home depot') &&
      (expHaystack.includes('home depot') || expHaystack.includes('homedepot'))) ||
    (srcLower === 'wt' && (modeLower.includes('wire') || descLower.includes('wire')))
  ) {
    score += 25;
    reasons.push(`${tx.notes || tx.source} mode`);
  }

  // Tab <-> Puja hint
  const pujaLower = expense.puja.trim().toLowerCase();
  if (tab === 'Puja' && pujaLower && pujaLower !== 'regular' && pujaLower !== 'none') {
    score += 15;
  } else if (tab === 'Regular' && (!pujaLower || pujaLower === 'regular' || pujaLower === 'none')) {
    score += 10;
  }

  // Token overlap across description, category, subcategory
  const bankTokens = extractTokens(`${tx.description} ${tx.source} ${tx.notes ?? ''}`);
  const expTokens = extractTokens(
    `${expense.description} ${expense.category} ${expense.subCategory}`
  );
  let shared = 0;
  for (const tok of bankTokens) {
    if (expTokens.has(tok)) {
      shared++;
    }
  }
  if (shared > 0) {
    score += Math.min(shared * 10, 40);
    reasons.push(`${shared} keyword match${shared === 1 ? '' : 'es'}`);
  }

  return { score, reason: reasons.join(' · ') };
}

export function findExpenseMatches(
  bankEntries: BankLedgerEntry[],
  expenses: ExpenseRecord[],
  dateToleranceDays: number | null = 0,
  reconLinks: ReconLink[] = []
): ReconciliationAnalysis {
  const validBankExpenses = bankEntries.filter(
    ({ tx }) =>
      tx.transactionType === 'Expense' &&
      tx.reviewStatus !== 'discarded' &&
      typeof tx.sheetRowNumber === 'number' &&
      tx.sheetRowNumber >= 1 &&
      Math.abs(tx.amountCents) > 0
  );

  const validExpenses = expenses.filter(
    (exp) =>
      typeof exp.sheetRowNumber === 'number' &&
      exp.sheetRowNumber >= 1 &&
      Math.round(Math.abs(exp.amount) * 100) > 0
  );

  const effectiveLinks = buildEffectiveReconLinks(
    reconLinks,
    validBankExpenses,
    validExpenses
  );

  const bankAllocMap = computeBankAllocationMap(validBankExpenses, effectiveLinks);
  const expAllocMap = computeExpenseAllocationMap(validExpenses, effectiveLinks);

  const bankById = new Map<string, BankLedgerEntry>();
  for (const entry of validBankExpenses) {
    const idNorm = entry.tx.uniqueId.trim().toLowerCase();
    if (idNorm && !bankById.has(idNorm)) {
      bankById.set(idNorm, entry);
    }
  }

  const expById = new Map<string, ExpenseRecord>();
  for (const exp of validExpenses) {
    const idNorm = exp.expId.trim().toLowerCase();
    if (idNorm && !expById.has(idNorm)) {
      expById.set(idNorm, exp);
    }
  }

  const matches: ReconciliationMatch[] = [];
  let alreadyReconciledCount = 0;
  const seenMatchKeys = new Set<string>();

  // Pass 0: Detect already-linked pairs (both fully synced & pairs needing backfill of IDs, Is_Recon, or Category)
  for (const link of effectiveLinks) {
    if (link.targetType !== 'Expense') continue;
    const bankEntry = bankById.get(link.bankUniqueId.trim().toLowerCase());
    const matchedExp = expById.get(link.targetId.trim().toLowerCase());
    if (!bankEntry || !matchedExp) continue;

    const bk = bankEntryKey(bankEntry);
    const ek = expenseRecordKey(matchedExp);
    const matchKey = `${bk}<->${ek}`;
    if (seenMatchKeys.has(matchKey)) continue;
    seenMatchKeys.add(matchKey);

    const bankSummary = bankAllocMap.get(bk);
    const expSummary = expAllocMap.get(ek);
    if (!bankSummary || !expSummary) continue;

    const expectedBankTargetId = formatIdList(bankSummary.partnerIds);
    const currentBankTargetId = formatIdList(parseIdList(bankEntry.tx.targetId));
    const needsBankTargetIdUpdate =
      currentBankTargetId.toLowerCase() !== expectedBankTargetId.toLowerCase();

    const expectedBankIsRecon = bankSummary.derivedIsRecon;
    const needsBankIsReconUpdate = (bankEntry.tx.isRecon ?? 'No') !== expectedBankIsRecon;

    const expectedBankCategory = bankSummary.derivedCategory ?? '';
    const needsBankCategoryUpdate =
      Boolean(expectedBankCategory) &&
      (bankEntry.tx.category ?? '').trim() !== expectedBankCategory;

    const expectedExpReconSource = expSummary.derivedReconSource ?? '';
    const needsExpenseReconSourceUpdate =
      Boolean(expectedExpReconSource) &&
      matchedExp.reconSource.trim() !== expectedExpReconSource;

    const expectedExpReconId = formatIdList(expSummary.partnerIds);
    const currentExpReconId = formatIdList(parseIdList(matchedExp.reconSourceId));
    const needsExpenseReconIdUpdate =
      currentExpReconId.toLowerCase() !== expectedExpReconId.toLowerCase();

    const expectedExpIsRecon = expSummary.derivedIsRecon;
    const needsExpenseIsReconUpdate = matchedExp.isRecon !== expectedExpIsRecon;

    const needsBankUpdate =
      needsBankTargetIdUpdate || needsBankIsReconUpdate || needsBankCategoryUpdate;
    const needsExpenseUpdate =
      needsExpenseReconSourceUpdate || needsExpenseReconIdUpdate || needsExpenseIsReconUpdate;

    if (!needsBankUpdate && !needsExpenseUpdate) {
      if (bankSummary.status === 'full' || expSummary.status === 'full') {
        alreadyReconciledCount++;
      }
      continue;
    }

    const bankDays = parseIsoDateToUtcDays(bankEntry.tx.date);
    const expDays = parseIsoDateToUtcDays(matchedExp.date);
    const diff =
      bankDays !== null && expDays !== null ? Math.abs(bankDays - expDays) : 0;

    const reasonParts: string[] = [];
    if (needsBankTargetIdUpdate && !needsExpenseReconIdUpdate) {
      reasonParts.push('Recon Source_ID linked · Backfill Target ID');
    } else if (!needsBankTargetIdUpdate && needsExpenseReconIdUpdate) {
      reasonParts.push('Target ID linked · Backfill Recon Source_ID');
    } else {
      reasonParts.push('Linked pair');
    }
    if (needsExpenseReconSourceUpdate) {
      reasonParts.push(`Set Recon Source "${expectedExpReconSource}"`);
    }
    if (needsBankIsReconUpdate || needsExpenseIsReconUpdate) {
      reasonParts.push(`Sync Is_Recon`);
    }
    if (needsBankCategoryUpdate) {
      reasonParts.push(`Set Category "${expectedBankCategory}"`);
    }

    matches.push({
      matchKey,
      bankTab: bankEntry.tab,
      bankTx: bankEntry.tx,
      expense: matchedExp,
      dateDiffDays: diff,
      score: 1000,
      reason: reasonParts.join(' · '),
      needsBankTargetIdUpdate,
      needsBankIsReconUpdate,
      needsBankCategoryUpdate,
      needsExpenseReconSourceUpdate,
      needsExpenseReconIdUpdate,
      needsExpenseIsReconUpdate,
      needsBankUpdate,
      needsExpenseUpdate,
      matchedAmount: link.allocatedAmount,
      resultingBankTargetId: expectedBankTargetId,
      resultingBankIsRecon: expectedBankIsRecon,
      resultingBankCategory: expectedBankCategory || undefined,
      resultingExpenseReconSource: expectedExpReconSource || undefined,
      resultingExpenseReconId: expectedExpReconId,
      resultingExpenseIsRecon: expectedExpIsRecon,
    });
  }

  // Pass 1: Match remaining unallocated Bank Expenses vs remaining unallocated Expense Ledger records (1:1 exact remaining balance)
  const eligibleBank = validBankExpenses.filter((entry) => {
    const summary = bankAllocMap.get(bankEntryKey(entry));
    return summary && summary.remainingCents > RECON_PENNY_TOLERANCE_CENTS;
  });

  const eligibleExpenses = validExpenses.filter((exp) => {
    const summary = expAllocMap.get(expenseRecordKey(exp));
    return summary && summary.remainingCents > RECON_PENNY_TOLERANCE_CENTS;
  });

  // Index eligible expenses by remaining cents for fast lookup
  const expensesByRemainingCents = new Map<number, ExpenseRecord[]>();
  for (const exp of eligibleExpenses) {
    const summary = expAllocMap.get(expenseRecordKey(exp));
    if (!summary) continue;
    const cents = summary.remainingCents;
    const arr = expensesByRemainingCents.get(cents) ?? [];
    arr.push(exp);
    expensesByRemainingCents.set(cents, arr);
  }

  interface ScoredPair {
    bankEntry: BankLedgerEntry;
    expense: ExpenseRecord;
    dateDiffDays: number;
    score: number;
    reason: string;
    matchedCents: number;
  }

  const candidatePairs: ScoredPair[] = [];

  for (const bankEntry of eligibleBank) {
    const bankSummary = bankAllocMap.get(bankEntryKey(bankEntry));
    if (!bankSummary) continue;
    const bankRemCents = bankSummary.remainingCents;

    // Allow +/- 1 cent lookup for rounding tolerance
    const candidateExps: ExpenseRecord[] = [];
    for (
      let delta = -RECON_PENNY_TOLERANCE_CENTS;
      delta <= RECON_PENNY_TOLERANCE_CENTS;
      delta++
    ) {
      const bucket = expensesByRemainingCents.get(bankRemCents + delta);
      if (bucket) {
        for (const exp of bucket) {
          candidateExps.push(exp);
        }
      }
    }
    if (candidateExps.length === 0) continue;

    const bankDays = parseIsoDateToUtcDays(bankEntry.tx.date);
    const ignoreDate = dateToleranceDays === null;

    for (const exp of candidateExps) {
      const bk = bankEntryKey(bankEntry);
      const ek = expenseRecordKey(exp);
      if (seenMatchKeys.has(`${bk}<->${ek}`)) continue;

      let dateDiffDays = 0;
      const expDays = bankDays !== null ? parseIsoDateToUtcDays(exp.date) : null;

      if (bankDays !== null && expDays !== null) {
        dateDiffDays = Math.abs(bankDays - expDays);
      } else if (!ignoreDate && bankEntry.tx.date.trim() !== exp.date.trim()) {
        continue;
      }

      if (dateToleranceDays !== null && dateDiffDays > dateToleranceDays) continue;

      const expSummary = expAllocMap.get(ek);
      const isRemainingMatch =
        bankSummary.links.length > 0 || (expSummary?.links.length ?? 0) > 0;
      const { score, reason } = scoreCandidate(
        bankEntry,
        exp,
        dateDiffDays,
        ignoreDate,
        isRemainingMatch
      );
      candidatePairs.push({
        bankEntry,
        expense: exp,
        dateDiffDays,
        score,
        reason,
        matchedCents: bankRemCents,
      });
    }
  }

  // Sort best matches first for greedy 1-to-1 assignment on remaining balances
  candidatePairs.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.dateDiffDays !== b.dateDiffDays) return a.dateDiffDays - b.dateDiffDays;
    return b.bankEntry.tx.date.localeCompare(a.bankEntry.tx.date);
  });

  const claimedBankKeys = new Set<string>();
  const claimedExpKeys = new Set<string>();

  for (const pair of candidatePairs) {
    const bk = bankEntryKey(pair.bankEntry);
    const ek = expenseRecordKey(pair.expense);
    if (claimedBankKeys.has(bk) || claimedExpKeys.has(ek)) continue;

    const bankSummary = bankAllocMap.get(bk);
    const expSummary = expAllocMap.get(ek);
    if (!bankSummary || !expSummary) continue;

    claimedBankKeys.add(bk);
    claimedExpKeys.add(ek);
    seenMatchKeys.add(`${bk}<->${ek}`);

    const resultingBankTargetId = formatIdList([
      ...bankSummary.partnerIds,
      pair.expense.expId,
    ]);
    const expCat = pair.expense.category.trim();
    const combinedCategories = Array.from(
      new Set(
        [...bankSummary.distinctCategories, expCat]
          .map((c) => c.trim())
          .filter(Boolean)
      )
    );
    const resultingBankCategory =
      combinedCategories.length === 0
        ? ''
        : combinedCategories.length === 1
          ? combinedCategories[0]
          : MULTIPLE_CATEGORY_LABEL;

    const needsBankCategoryUpdate =
      Boolean(resultingBankCategory) &&
      (pair.bankEntry.tx.category ?? '').trim() !== resultingBankCategory;
    const needsBankIsReconUpdate = pair.bankEntry.tx.isRecon !== 'Yes';

    const resultingExpenseReconSource = formatBankReconSource([
      ...expSummary.links.map((l) => l.bankTab),
      pair.bankEntry.tab,
    ]);
    const needsExpenseReconSourceUpdate =
      pair.expense.reconSource.trim() !== resultingExpenseReconSource;

    const resultingExpenseReconId = formatIdList([
      ...expSummary.partnerIds,
      pair.bankEntry.tx.uniqueId,
    ]);
    const needsExpenseIsReconUpdate = pair.expense.isRecon !== 'Yes';

    matches.push({
      matchKey: `${bk}<->${ek}`,
      bankTab: pair.bankEntry.tab,
      bankTx: pair.bankEntry.tx,
      expense: pair.expense,
      dateDiffDays: pair.dateDiffDays,
      score: pair.score,
      reason: pair.reason,
      needsBankTargetIdUpdate: true,
      needsBankIsReconUpdate,
      needsBankCategoryUpdate,
      needsExpenseReconSourceUpdate,
      needsExpenseReconIdUpdate: true,
      needsExpenseIsReconUpdate,
      needsBankUpdate: true,
      needsExpenseUpdate: true,
      matchedAmount: fromCents(pair.matchedCents),
      resultingBankTargetId,
      resultingBankIsRecon: 'Yes',
      resultingBankCategory: resultingBankCategory || undefined,
      resultingExpenseReconSource,
      resultingExpenseReconId,
      resultingExpenseIsRecon: 'Yes',
    });
  }

  matches.sort((a, b) => b.bankTx.date.localeCompare(a.bankTx.date));

  let unmatchedBankCount = 0;
  let unmatchedBankCents = 0;
  for (const entry of validBankExpenses) {
    const bk = bankEntryKey(entry);
    if (claimedBankKeys.has(bk)) continue;
    const summary = bankAllocMap.get(bk);
    const rem = summary ? summary.remainingCents : Math.abs(entry.tx.amountCents);
    if (rem > RECON_PENNY_TOLERANCE_CENTS) {
      unmatchedBankCount++;
      unmatchedBankCents += rem;
    }
  }

  let unmatchedExpenseCount = 0;
  let unmatchedExpenseCents = 0;
  for (const exp of validExpenses) {
    const ek = expenseRecordKey(exp);
    if (claimedExpKeys.has(ek)) continue;
    const summary = expAllocMap.get(ek);
    const rem = summary ? summary.remainingCents : toCents(Math.abs(exp.amount));
    if (rem > RECON_PENNY_TOLERANCE_CENTS) {
      unmatchedExpenseCount++;
      unmatchedExpenseCents += rem;
    }
  }

  return {
    bankExpenseCount: validBankExpenses.length,
    expenseLedgerCount: validExpenses.length,
    alreadyReconciledCount,
    matches,
    unmatchedBankCount,
    unmatchedBankAmount: fromCents(unmatchedBankCents),
    unmatchedExpenseCount,
    unmatchedExpenseAmount: fromCents(unmatchedExpenseCents),
  };
}

export interface IncomeReconciliationMatch {
  matchKey: string;
  bankTab: AccountType;
  bankTx: NormalizedTransaction;
  income: IncomeRecord;
  dateDiffDays: number;
  score: number;
  reason: string;
  needsBankTargetIdUpdate: boolean;
  needsBankIsReconUpdate: boolean;
  needsBankCategoryUpdate: boolean;
  needsIncomeReconSourceUpdate?: boolean;
  needsIncomeReconIdUpdate: boolean;
  needsIncomeIsReconUpdate: boolean;
  needsBankUpdate: boolean;
  needsIncomeUpdate: boolean;
  matchedAmount?: number;
  resultingBankTargetId?: string;
  resultingBankIsRecon?: 'Yes' | 'No';
  resultingBankCategory?: string;
  resultingIncomeReconSource?: string;
  resultingIncomeReconId?: string;
  resultingIncomeIsRecon?: 'Yes' | 'No';
}

export interface IncomeReconciliationAnalysis {
  bankIncomeCount: number;
  incomeLedgerCount: number;
  alreadyReconciledCount: number;
  matches: IncomeReconciliationMatch[];
  unmatchedBankCount: number;
  unmatchedBankAmount: number;
  unmatchedIncomeCount: number;
  unmatchedIncomeAmount: number;
}

function scoreIncomeCandidate(
  bankEntry: BankLedgerEntry,
  income: IncomeRecord,
  dateDiffDays: number,
  ignoreDate: boolean,
  isRemainingBalanceMatch: boolean
): { score: number; reason: string } {
  const { tab, tx } = bankEntry;
  let score = ignoreDate ? 100 : 100 - dateDiffDays * 10;
  const reasons: string[] = [];

  if (isRemainingBalanceMatch) {
    reasons.push(
      dateDiffDays === 0
        ? 'Remaining balance · Same date'
        : `Remaining balance (±${dateDiffDays}d)`
    );
  } else if (ignoreDate) {
    reasons.push(
      dateDiffDays === 0 ? 'Exact amount · Same date' : `Exact amount (${dateDiffDays}d apart)`
    );
  } else if (dateDiffDays === 0) {
    reasons.push('Exact date & amount');
  } else {
    reasons.push(`Exact amount (±${dateDiffDays}d)`);
  }

  const ref = tx.referenceNumber.trim().toLowerCase();
  const incHaystack =
    `${income.description} ${income.paymentMode} ${income.category} ${income.subCategory} ${income.notes}`.toLowerCase();
  if (ref.length >= 3 && incHaystack.includes(ref)) {
    score += 60;
    reasons.push(`Ref #${tx.referenceNumber}`);
  }

  const srcLower = tx.source.toLowerCase();
  const modeLower = income.paymentMode.toLowerCase();
  const descLower = income.description.toLowerCase();

  if (
    (srcLower === 'check' && modeLower.includes('check')) ||
    (srcLower === 'zelle' && (modeLower.includes('zelle') || descLower.includes('zelle'))) ||
    (srcLower === 'cash' && modeLower.includes('cash')) ||
    (srcLower === 'stripe' && (modeLower.includes('stripe') || descLower.includes('stripe'))) ||
    (srcLower === 'sumup' && (modeLower.includes('sumup') || descLower.includes('sumup'))) ||
    (srcLower === 'deposit' && (modeLower.includes('deposit') || modeLower.includes('check') || modeLower.includes('cash'))) ||
    (srcLower === 'wt' && (modeLower.includes('wire') || descLower.includes('wire')))
  ) {
    score += 25;
    reasons.push(`${tx.source} mode`);
  }

  const pujaLower = income.puja.trim().toLowerCase();
  if (tab === 'Puja' && pujaLower && pujaLower !== 'regular' && pujaLower !== 'none') {
    score += 15;
  } else if (tab === 'Regular' && (!pujaLower || pujaLower === 'regular' || pujaLower === 'none')) {
    score += 10;
  }

  const bankTokens = extractTokens(`${tx.description} ${tx.source} ${tx.notes ?? ''}`);
  const incTokens = extractTokens(
    `${income.description} ${income.category} ${income.subCategory} ${income.notes}`
  );
  let shared = 0;
  for (const tok of bankTokens) {
    if (incTokens.has(tok)) shared++;
  }
  if (shared > 0) {
    score += Math.min(shared * 10, 40);
    reasons.push(`${shared} keyword match${shared === 1 ? '' : 'es'}`);
  }

  return { score, reason: reasons.join(' · ') };
}

export function findIncomeMatches(
  bankEntries: BankLedgerEntry[],
  incomes: IncomeRecord[],
  dateToleranceDays: number | null = 0,
  reconLinks: ReconLink[] = []
): IncomeReconciliationAnalysis {
  const validBankIncomes = bankEntries.filter(
    ({ tx }) =>
      tx.transactionType === 'Income' &&
      tx.reviewStatus !== 'discarded' &&
      typeof tx.sheetRowNumber === 'number' &&
      tx.sheetRowNumber >= 1 &&
      Math.abs(tx.amountCents) > 0
  );

  const validIncomes = incomes.filter(
    (inc) =>
      typeof inc.sheetRowNumber === 'number' &&
      inc.sheetRowNumber >= 1 &&
      Math.round(Math.abs(inc.amount) * 100) > 0
  );

  const effectiveLinks = buildEffectiveReconLinks(
    reconLinks,
    validBankIncomes,
    [],
    validIncomes
  );

  const bankAllocMap = computeBankAllocationMap(validBankIncomes, effectiveLinks);
  const incAllocMap = computeIncomeAllocationMap(validIncomes, effectiveLinks);

  const bankById = new Map<string, BankLedgerEntry>();
  for (const entry of validBankIncomes) {
    const idNorm = entry.tx.uniqueId.trim().toLowerCase();
    if (idNorm && !bankById.has(idNorm)) bankById.set(idNorm, entry);
  }

  const incById = new Map<string, IncomeRecord>();
  for (const inc of validIncomes) {
    const idNorm = inc.incId.trim().toLowerCase();
    if (idNorm && !incById.has(idNorm)) incById.set(idNorm, inc);
  }

  const matches: IncomeReconciliationMatch[] = [];
  let alreadyReconciledCount = 0;
  const seenMatchKeys = new Set<string>();

  // Pass 0: Already-linked pairs needing backfill
  for (const link of effectiveLinks) {
    if (link.targetType !== 'Income') continue;
    const bankEntry = bankById.get(link.bankUniqueId.trim().toLowerCase());
    const matchedInc = incById.get(link.targetId.trim().toLowerCase());
    if (!bankEntry || !matchedInc) continue;

    const bk = bankEntryKey(bankEntry);
    const ik = incomeRecordKey(matchedInc);
    const matchKey = `${bk}<->${ik}`;
    if (seenMatchKeys.has(matchKey)) continue;
    seenMatchKeys.add(matchKey);

    const bankSummary = bankAllocMap.get(bk);
    const incSummary = incAllocMap.get(ik);
    if (!bankSummary || !incSummary) continue;

    const expectedBankTargetId = formatIdList(bankSummary.partnerIds);
    const currentBankTargetId = formatIdList(parseIdList(bankEntry.tx.targetId));
    const needsBankTargetIdUpdate =
      currentBankTargetId.toLowerCase() !== expectedBankTargetId.toLowerCase();

    const expectedBankIsRecon = bankSummary.derivedIsRecon;
    const needsBankIsReconUpdate = (bankEntry.tx.isRecon ?? 'No') !== expectedBankIsRecon;

    const expectedBankCategory = bankSummary.derivedCategory ?? '';
    const needsBankCategoryUpdate =
      Boolean(expectedBankCategory) &&
      (bankEntry.tx.category ?? '').trim() !== expectedBankCategory;

    const expectedIncReconSource = incSummary.derivedReconSource ?? '';
    const needsIncomeReconSourceUpdate =
      Boolean(expectedIncReconSource) &&
      matchedInc.reconSource.trim() !== expectedIncReconSource;

    const expectedIncReconId = formatIdList(incSummary.partnerIds);
    const currentIncReconId = formatIdList(parseIdList(matchedInc.reconSourceId));
    const needsIncomeReconIdUpdate =
      currentIncReconId.toLowerCase() !== expectedIncReconId.toLowerCase();

    const expectedIncIsRecon = incSummary.derivedIsRecon;
    const needsIncomeIsReconUpdate = matchedInc.isRecon !== expectedIncIsRecon;

    const needsBankUpdate =
      needsBankTargetIdUpdate || needsBankIsReconUpdate || needsBankCategoryUpdate;
    const needsIncomeUpdate =
      needsIncomeReconSourceUpdate || needsIncomeReconIdUpdate || needsIncomeIsReconUpdate;

    if (!needsBankUpdate && !needsIncomeUpdate) {
      if (bankSummary.status === 'full' || incSummary.status === 'full') {
        alreadyReconciledCount++;
      }
      continue;
    }

    const bankDays = parseIsoDateToUtcDays(bankEntry.tx.date);
    const incDays = parseIsoDateToUtcDays(matchedInc.date);
    const diff =
      bankDays !== null && incDays !== null ? Math.abs(bankDays - incDays) : 0;

    const reasonParts: string[] = [];
    if (needsBankTargetIdUpdate && !needsIncomeReconIdUpdate) {
      reasonParts.push('Recon Source_ID linked · Backfill Target ID');
    } else if (!needsBankTargetIdUpdate && needsIncomeReconIdUpdate) {
      reasonParts.push('Target ID linked · Backfill Recon Source_ID');
    } else {
      reasonParts.push('Linked pair');
    }
    if (needsIncomeReconSourceUpdate) {
      reasonParts.push(`Set Recon Source "${expectedIncReconSource}"`);
    }
    if (needsBankIsReconUpdate || needsIncomeIsReconUpdate) {
      reasonParts.push('Sync Is_Recon');
    }
    if (needsBankCategoryUpdate) {
      reasonParts.push(`Set Category "${expectedBankCategory}"`);
    }

    matches.push({
      matchKey,
      bankTab: bankEntry.tab,
      bankTx: bankEntry.tx,
      income: matchedInc,
      dateDiffDays: diff,
      score: 1000,
      reason: reasonParts.join(' · '),
      needsBankTargetIdUpdate,
      needsBankIsReconUpdate,
      needsBankCategoryUpdate,
      needsIncomeReconSourceUpdate,
      needsIncomeReconIdUpdate,
      needsIncomeIsReconUpdate,
      needsBankUpdate,
      needsIncomeUpdate,
      matchedAmount: link.allocatedAmount,
      resultingBankTargetId: expectedBankTargetId,
      resultingBankIsRecon: expectedBankIsRecon,
      resultingBankCategory: expectedBankCategory || undefined,
      resultingIncomeReconSource: expectedIncReconSource || undefined,
      resultingIncomeReconId: expectedIncReconId,
      resultingIncomeIsRecon: expectedIncIsRecon,
    });
  }

  // Pass 1: Match remaining unallocated Bank Income vs Income_Ledger records
  const eligibleBank = validBankIncomes.filter((entry) => {
    const summary = bankAllocMap.get(bankEntryKey(entry));
    return summary && summary.remainingCents > RECON_PENNY_TOLERANCE_CENTS;
  });

  const eligibleIncomes = validIncomes.filter((inc) => {
    const summary = incAllocMap.get(incomeRecordKey(inc));
    return summary && summary.remainingCents > RECON_PENNY_TOLERANCE_CENTS;
  });

  const incomesByRemainingCents = new Map<number, IncomeRecord[]>();
  for (const inc of eligibleIncomes) {
    const summary = incAllocMap.get(incomeRecordKey(inc));
    if (!summary) continue;
    const cents = summary.remainingCents;
    const arr = incomesByRemainingCents.get(cents) ?? [];
    arr.push(inc);
    incomesByRemainingCents.set(cents, arr);
  }

  interface ScoredIncomePair {
    bankEntry: BankLedgerEntry;
    income: IncomeRecord;
    dateDiffDays: number;
    score: number;
    reason: string;
    matchedCents: number;
  }

  const candidatePairs: ScoredIncomePair[] = [];

  for (const bankEntry of eligibleBank) {
    const bankSummary = bankAllocMap.get(bankEntryKey(bankEntry));
    if (!bankSummary) continue;
    const bankRemCents = bankSummary.remainingCents;

    const candidateIncs: IncomeRecord[] = [];
    for (
      let delta = -RECON_PENNY_TOLERANCE_CENTS;
      delta <= RECON_PENNY_TOLERANCE_CENTS;
      delta++
    ) {
      const bucket = incomesByRemainingCents.get(bankRemCents + delta);
      if (bucket) {
        for (const inc of bucket) candidateIncs.push(inc);
      }
    }
    if (candidateIncs.length === 0) continue;

    const bankDays = parseIsoDateToUtcDays(bankEntry.tx.date);
    const ignoreDate = dateToleranceDays === null;

    for (const inc of candidateIncs) {
      const bk = bankEntryKey(bankEntry);
      const ik = incomeRecordKey(inc);
      if (seenMatchKeys.has(`${bk}<->${ik}`)) continue;

      let dateDiffDays = 0;
      const incDays = bankDays !== null ? parseIsoDateToUtcDays(inc.date) : null;

      if (bankDays !== null && incDays !== null) {
        dateDiffDays = Math.abs(bankDays - incDays);
      } else if (!ignoreDate && bankEntry.tx.date.trim() !== inc.date.trim()) {
        continue;
      }

      if (dateToleranceDays !== null && dateDiffDays > dateToleranceDays) continue;

      const incSummary = incAllocMap.get(ik);
      const isRemainingMatch =
        bankSummary.links.length > 0 || (incSummary?.links.length ?? 0) > 0;
      const { score, reason } = scoreIncomeCandidate(
        bankEntry,
        inc,
        dateDiffDays,
        ignoreDate,
        isRemainingMatch
      );
      candidatePairs.push({
        bankEntry,
        income: inc,
        dateDiffDays,
        score,
        reason,
        matchedCents: bankRemCents,
      });
    }
  }

  candidatePairs.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.dateDiffDays !== b.dateDiffDays) return a.dateDiffDays - b.dateDiffDays;
    return b.bankEntry.tx.date.localeCompare(a.bankEntry.tx.date);
  });

  const claimedBankKeys = new Set<string>();
  const claimedIncKeys = new Set<string>();

  for (const pair of candidatePairs) {
    const bk = bankEntryKey(pair.bankEntry);
    const ik = incomeRecordKey(pair.income);
    if (claimedBankKeys.has(bk) || claimedIncKeys.has(ik)) continue;

    const bankSummary = bankAllocMap.get(bk);
    const incSummary = incAllocMap.get(ik);
    if (!bankSummary || !incSummary) continue;

    claimedBankKeys.add(bk);
    claimedIncKeys.add(ik);
    seenMatchKeys.add(`${bk}<->${ik}`);

    const resultingBankTargetId = formatIdList([
      ...bankSummary.partnerIds,
      pair.income.incId,
    ]);
    const incCat = pair.income.category.trim();
    const combinedCategories = Array.from(
      new Set(
        [...bankSummary.distinctCategories, incCat]
          .map((c) => c.trim())
          .filter(Boolean)
      )
    );
    const resultingBankCategory =
      combinedCategories.length === 0
        ? ''
        : combinedCategories.length === 1
          ? combinedCategories[0]
          : MULTIPLE_CATEGORY_LABEL;

    const needsBankCategoryUpdate =
      Boolean(resultingBankCategory) &&
      (pair.bankEntry.tx.category ?? '').trim() !== resultingBankCategory;
    const needsBankIsReconUpdate = pair.bankEntry.tx.isRecon !== 'Yes';

    const resultingIncomeReconSource = formatBankReconSource([
      ...incSummary.links.map((l) => l.bankTab),
      pair.bankEntry.tab,
    ]);
    const needsIncomeReconSourceUpdate =
      pair.income.reconSource.trim() !== resultingIncomeReconSource;

    const resultingIncomeReconId = formatIdList([
      ...incSummary.partnerIds,
      pair.bankEntry.tx.uniqueId,
    ]);
    const needsIncomeIsReconUpdate = pair.income.isRecon !== 'Yes';

    matches.push({
      matchKey: `${bk}<->${ik}`,
      bankTab: pair.bankEntry.tab,
      bankTx: pair.bankEntry.tx,
      income: pair.income,
      dateDiffDays: pair.dateDiffDays,
      score: pair.score,
      reason: pair.reason,
      needsBankTargetIdUpdate: true,
      needsBankIsReconUpdate,
      needsBankCategoryUpdate,
      needsIncomeReconSourceUpdate,
      needsIncomeReconIdUpdate: true,
      needsIncomeIsReconUpdate,
      needsBankUpdate: true,
      needsIncomeUpdate: true,
      matchedAmount: fromCents(pair.matchedCents),
      resultingBankTargetId,
      resultingBankIsRecon: 'Yes',
      resultingBankCategory: resultingBankCategory || undefined,
      resultingIncomeReconSource,
      resultingIncomeReconId,
      resultingIncomeIsRecon: 'Yes',
    });
  }

  matches.sort((a, b) => b.bankTx.date.localeCompare(a.bankTx.date));

  let unmatchedBankCount = 0;
  let unmatchedBankCents = 0;
  for (const entry of validBankIncomes) {
    const bk = bankEntryKey(entry);
    if (claimedBankKeys.has(bk)) continue;
    const summary = bankAllocMap.get(bk);
    const rem = summary ? summary.remainingCents : Math.abs(entry.tx.amountCents);
    if (rem > RECON_PENNY_TOLERANCE_CENTS) {
      unmatchedBankCount++;
      unmatchedBankCents += rem;
    }
  }

  let unmatchedIncomeCount = 0;
  let unmatchedIncomeCents = 0;
  for (const inc of validIncomes) {
    const ik = incomeRecordKey(inc);
    if (claimedIncKeys.has(ik)) continue;
    const summary = incAllocMap.get(ik);
    const rem = summary ? summary.remainingCents : toCents(Math.abs(inc.amount));
    if (rem > RECON_PENNY_TOLERANCE_CENTS) {
      unmatchedIncomeCount++;
      unmatchedIncomeCents += rem;
    }
  }

  return {
    bankIncomeCount: validBankIncomes.length,
    incomeLedgerCount: validIncomes.length,
    alreadyReconciledCount,
    matches,
    unmatchedBankCount,
    unmatchedBankAmount: fromCents(unmatchedBankCents),
    unmatchedIncomeCount,
    unmatchedIncomeAmount: fromCents(unmatchedIncomeCents),
  };
}

export interface LinkedBankFieldPatch {
  sheetRowNumber: number;
  targetId?: string;
  isRecon?: 'Yes' | 'No';
  category?: string;
}

export interface LinkedExpenseFieldPatch {
  sheetRowNumber: number;
  reconSource?: string;
  reconSourceId?: string;
  isRecon?: 'Yes' | 'No';
}

export interface LinkedIncomeFieldPatch {
  sheetRowNumber: number;
  reconSource?: string;
  reconSourceId?: string;
  isRecon?: 'Yes' | 'No';
}

export interface LinkedSyncPlan {
  linkedPairCount: number;
  bankUpdatesByTab: Record<AccountType, LinkedBankFieldPatch[]>;
  expenseUpdates: LinkedExpenseFieldPatch[];
  incomeUpdates: LinkedIncomeFieldPatch[];
}

export function findLinkedSyncUpdates(
  bankEntries: BankLedgerEntry[],
  expenses: ExpenseRecord[],
  reconLinks: ReconLink[] = [],
  incomes: IncomeRecord[] = []
): LinkedSyncPlan {
  const sheetBanks = bankEntries.filter(
    ({ tx }) =>
      tx.reviewStatus !== 'discarded' &&
      typeof tx.sheetRowNumber === 'number' &&
      tx.sheetRowNumber >= 1
  );
  const sheetExpenses = expenses.filter(
    (exp) => typeof exp.sheetRowNumber === 'number' && exp.sheetRowNumber >= 1
  );
  const sheetIncomes = incomes.filter(
    (inc) => typeof inc.sheetRowNumber === 'number' && inc.sheetRowNumber >= 1
  );

  const effectiveLinks = buildEffectiveReconLinks(
    reconLinks,
    sheetBanks,
    sheetExpenses,
    sheetIncomes
  );

  const { bankUpdatesByTab, expenseUpdates, incomeUpdates } = computeDerivedLedgerSyncPatches(
    effectiveLinks,
    sheetBanks,
    sheetExpenses,
    { incomes: sheetIncomes }
  );

  return {
    linkedPairCount: effectiveLinks.length,
    bankUpdatesByTab,
    expenseUpdates,
    incomeUpdates,
  };
}
