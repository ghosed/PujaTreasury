import {
  CategoryBreakdownItem,
  ChatbotFilters,
  DashboardAnalyticsResult,
  IncomeCategoryBreakdownItem,
  LedgerSnapshotPayload,
  MonthlyTrendItem,
  SnapshotBankRow,
  SnapshotCatSubcatRow,
  SnapshotExpenseRow,
  SnapshotIncomeRow,
  SourceBreakdownItem,
} from '../types/chatbot';
import { CategoryBudgetRecord, ExpenseLookups, ExpenseRecord } from '../types/expense';
import { IncomeLookups, IncomeRecord } from '../types/income';
import { AccountType, NormalizedTransaction } from '../types/statement';
import { isUncategorizedCategory, normalizeBankExpenseCategory } from './statementProcessor';

export function formatUsdFromCents(cents: number): string {
  const value = cents / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function centsToUsd(cents: number): number {
  return Math.round(cents) / 100;
}

function classifyExpenseLedgerGroup(pujaRaw: string): AccountType {
  const lower = pujaRaw.trim().toLowerCase();
  if (lower.includes('regular')) {
    return 'Regular';
  }
  return 'Puja';
}

function normalizePaymentStatus(statusRaw: string): 'Paid' | 'Pending' | 'Other' {
  const lower = statusRaw.trim().toLowerCase();
  if (lower === 'paid') return 'Paid';
  if (lower === 'pending' || lower === 'unpaid' || lower === 'due') return 'Pending';
  return 'Other';
}

export function isSeedMoneySubCategory(subCategory: string): boolean {
  return subCategory.trim().replace(/\s+/g, ' ').toLowerCase() === 'seed money';
}

function parseNormalizedLinkedIds(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
}

export function buildLedgerSnapshot(
  expenses: ExpenseRecord[],
  lookups: ExpenseLookups,
  bankPujaTransactions: NormalizedTransaction[],
  bankRegularTransactions: NormalizedTransaction[],
  filters: ChatbotFilters,
  categoryBudgets: CategoryBudgetRecord[] = [],
  incomes: IncomeRecord[] = [],
  incomeLookups?: IncomeLookups,
  incomeCategoryBudgets: CategoryBudgetRecord[] = []
): LedgerSnapshotPayload {
  const seedMoneyExpIds = new Set<string>();
  const seedMoneyReconBankIds = new Set<string>();
  const nonSeedMoneyReconBankIds = new Set<string>();

  const includedExpenses: ExpenseRecord[] = [];
  for (const rec of expenses) {
    if (isSeedMoneySubCategory(rec.subCategory)) {
      const normalizedExpId = rec.expId.trim().toLowerCase();
      if (normalizedExpId) {
        seedMoneyExpIds.add(normalizedExpId);
      }
      for (const bankId of parseNormalizedLinkedIds(rec.reconSourceId)) {
        seedMoneyReconBankIds.add(bankId);
      }
      continue;
    }

    includedExpenses.push(rec);
    for (const bankId of parseNormalizedLinkedIds(rec.reconSourceId)) {
      nonSeedMoneyReconBankIds.add(bankId);
    }
  }

  const isSeedMoneyBankTransaction = (tx: NormalizedTransaction): boolean => {
    if (isSeedMoneySubCategory(tx.category ?? '')) {
      return true;
    }

    const linkedExpIds = parseNormalizedLinkedIds(tx.targetId);
    if (linkedExpIds.length > 0) {
      return linkedExpIds.every((id) => seedMoneyExpIds.has(id));
    }

    const normalizedBankId = tx.uniqueId.trim().toLowerCase();
    return (
      Boolean(normalizedBankId) &&
      seedMoneyReconBankIds.has(normalizedBankId) &&
      !nonSeedMoneyReconBankIds.has(normalizedBankId)
    );
  };

  const expenseRows: SnapshotExpenseRow[] = includedExpenses.map((rec) => {
    const amountCents = Math.round(rec.amount * 100);
    const pujaLabel = rec.puja.trim() || 'Unspecified';
    return {
      expId: rec.expId,
      puja: pujaLabel,
      ledgerGroup: classifyExpenseLedgerGroup(pujaLabel),
      date: rec.date,
      amountCents,
      amountUsd: centsToUsd(amountCents),
      category: rec.category.trim() || 'Uncategorized',
      subCategory: rec.subCategory.trim() || 'Unspecified',
      status: rec.status.trim() || 'Unspecified',
      normalizedStatus: normalizePaymentStatus(rec.status),
      paymentMode: rec.paymentMode.trim() || 'Unspecified',
      description: rec.description.trim(),
      reconSource: rec.reconSource.trim(),
      reconSourceId: rec.reconSourceId.trim(),
      isRecon: rec.isRecon === 'Yes' ? 'Yes' : 'No',
      isLinked: rec.reconSourceId.trim() !== '',
    };
  });

  const toBankRow = (tx: NormalizedTransaction, accountTab: AccountType): SnapshotBankRow => {
    const signedCents = Number.isFinite(tx.amountCents)
      ? tx.amountCents
      : Math.round(tx.amount * 100);
    const absCents = Math.abs(signedCents);
    const targetId = (tx.targetId ?? '').trim();
    return {
      uniqueId: tx.uniqueId,
      accountTab,
      date: tx.date,
      amountCents: signedCents,
      absAmountCents: absCents,
      amountUsd: centsToUsd(absCents),
      transactionType: tx.transactionType,
      description: tx.description.trim(),
      referenceNumber: tx.referenceNumber.trim(),
      source: tx.source.trim() || 'Other',
      targetId,
      isRecon: tx.isRecon === 'Yes' ? 'Yes' : 'No',
      category: normalizeBankExpenseCategory(tx.transactionType, tx.category),
      isLinked: targetId !== '',
    };
  };

  const bankRows: SnapshotBankRow[] = [
    ...bankPujaTransactions
      .filter((tx) => tx.reviewStatus !== 'discarded' && !isSeedMoneyBankTransaction(tx))
      .map((tx) => toBankRow(tx, 'Puja')),
    ...bankRegularTransactions
      .filter((tx) => tx.reviewStatus !== 'discarded' && !isSeedMoneyBankTransaction(tx))
      .map((tx) => toBankRow(tx, 'Regular')),
  ];

  const catSubcats: SnapshotCatSubcatRow[] = [];
  for (const [category, subs] of Object.entries(lookups.catSubcatMap)) {
    for (const subCategory of subs) {
      if (isSeedMoneySubCategory(subCategory)) continue;
      catSubcats.push({ category, subCategory });
    }
  }

  const incomeRows: SnapshotIncomeRow[] = incomes.map((rec) => {
    const amountCents = Math.round(rec.amount * 100);
    const pujaLabel = rec.puja.trim() || 'Unspecified';
    return {
      incId: rec.incId,
      puja: pujaLabel,
      ledgerGroup: classifyExpenseLedgerGroup(pujaLabel),
      date: rec.date,
      amountCents,
      amountUsd: centsToUsd(amountCents),
      category: rec.category.trim() || 'Uncategorized',
      subCategory: rec.subCategory.trim() || 'Unspecified',
      status: rec.status.trim() || 'Unspecified',
      paymentMode: rec.paymentMode.trim() || 'Unspecified',
      description: rec.description.trim(),
      reconSource: rec.reconSource.trim(),
      reconSourceId: rec.reconSourceId.trim(),
      isRecon: rec.isRecon === 'Yes' ? 'Yes' : 'No',
      isLinked: rec.reconSourceId.trim() !== '',
      notes: (rec.notes ?? '').trim(),
    };
  });

  const incomeCatSubcats: SnapshotCatSubcatRow[] = [];
  if (incomeLookups) {
    for (const [category, subs] of Object.entries(incomeLookups.catSubcatMap)) {
      for (const subCategory of subs) {
        incomeCatSubcats.push({ category, subCategory });
      }
    }
  }

  const pujasMerged = Array.from(
    new Set([
      ...lookups.pujas,
      ...(incomeLookups?.pujas ?? []),
    ])
  );

  return {
    loadedAt: new Date().toISOString(),
    filters,
    expenses: expenseRows,
    incomes: incomeRows,
    bankTransactions: bankRows,
    catSubcats,
    incomeCatSubcats,
    categories: lookups.categories,
    incomeCategories: incomeLookups?.categories ?? [],
    pujas: pujasMerged,
    categoryBudgets: categoryBudgets.map((b) => ({
      category: b.category.trim(),
      budgetCents: b.budgetCents,
      budgetUsd: centsToUsd(b.budgetCents),
    })),
    incomeCategoryBudgets: incomeCategoryBudgets.map((b) => ({
      category: b.category.trim(),
      budgetCents: b.budgetCents,
      budgetUsd: centsToUsd(b.budgetCents),
    })),
  };
}

export function computeDashboardAnalytics(
  snapshot: LedgerSnapshotPayload,
  filters: ChatbotFilters
): DashboardAnalyticsResult {
  const filteredExpenses = snapshot.expenses.filter((row) => {
    if (filters.ledgerScope !== 'All' && row.ledgerGroup !== filters.ledgerScope) {
      return false;
    }
    if (filters.pujaTag !== 'all' && row.puja.toLowerCase() !== filters.pujaTag.toLowerCase()) {
      return false;
    }
    if (filters.paymentStatus === 'Paid' && row.normalizedStatus !== 'Paid') {
      return false;
    }
    if (filters.paymentStatus === 'Pending' && row.normalizedStatus !== 'Pending') {
      return false;
    }
    if (filters.linkState === 'Linked' && !row.isLinked) {
      return false;
    }
    if (filters.linkState === 'Unlinked' && row.isLinked) {
      return false;
    }
    if (filters.startDate && row.date < filters.startDate) {
      return false;
    }
    if (filters.endDate && row.date > filters.endDate) {
      return false;
    }
    return true;
  });

  const filteredBankAll = snapshot.bankTransactions.filter((row) => {
    if (filters.ledgerScope !== 'All' && row.accountTab !== filters.ledgerScope) {
      return false;
    }
    if (filters.startDate && row.date < filters.startDate) {
      return false;
    }
    if (filters.endDate && row.date > filters.endDate) {
      return false;
    }
    return true;
  });

  const filteredBankExpenses = filteredBankAll.filter((row) => {
    if (row.transactionType !== 'Expense') return false;
    if (filters.linkState === 'Linked' && !row.isLinked) return false;
    if (filters.linkState === 'Unlinked' && row.isLinked) return false;
    return true;
  });

  const filteredIncomes = (snapshot.incomes ?? []).filter((row) => {
    if (filters.ledgerScope !== 'All' && row.ledgerGroup !== filters.ledgerScope) {
      return false;
    }
    if (filters.pujaTag !== 'all' && row.puja.toLowerCase() !== filters.pujaTag.toLowerCase()) {
      return false;
    }
    if (filters.linkState === 'Linked' && !row.isLinked) {
      return false;
    }
    if (filters.linkState === 'Unlinked' && row.isLinked) {
      return false;
    }
    if (filters.startDate && row.date < filters.startDate) {
      return false;
    }
    if (filters.endDate && row.date > filters.endDate) {
      return false;
    }
    return true;
  });

  const filteredBankIncomes = filteredBankAll.filter((row) => {
    if (row.transactionType !== 'Income') return false;
    if (filters.linkState === 'Linked' && !row.isLinked) return false;
    if (filters.linkState === 'Unlinked' && row.isLinked) return false;
    return true;
  });

  // Expense KPIs
  let expenseTotalCents = 0;
  let paidCount = 0;
  let paidCents = 0;
  let pendingCount = 0;
  let pendingCents = 0;
  let acceptedCount = 0;
  let acceptedCents = 0;
  let expenseLinkedCount = 0;
  let expenseLinkedCents = 0;
  let expenseUnlinkedCount = 0;
  let expenseUnlinkedCents = 0;

  for (const exp of filteredExpenses) {
    expenseTotalCents += exp.amountCents;
    if (exp.normalizedStatus === 'Paid') {
      paidCount++;
      paidCents += exp.amountCents;
    } else if (exp.normalizedStatus === 'Pending') {
      pendingCount++;
      pendingCents += exp.amountCents;
    }
    if (exp.status.trim().toLowerCase() === 'accepted') {
      acceptedCount++;
      acceptedCents += exp.amountCents;
    }
    if (exp.isLinked) {
      expenseLinkedCount++;
      expenseLinkedCents += exp.amountCents;
    } else {
      expenseUnlinkedCount++;
      expenseUnlinkedCents += exp.amountCents;
    }
  }

  // Bank KPIs (overall + Puja / Regular split)
  let bankExpenseTotalCents = 0;
  let bankPujaExpenseCount = 0;
  let bankPujaExpenseCents = 0;
  let bankRegularExpenseCount = 0;
  let bankRegularExpenseCents = 0;
  let bankLinkedCount = 0;
  let bankLinkedCents = 0;
  let bankUnlinkedCount = 0;
  let bankUnlinkedCents = 0;
  let bankPujaUnlinkedCount = 0;
  let bankPujaUnlinkedCents = 0;
  let bankRegularUnlinkedCount = 0;
  let bankRegularUnlinkedCents = 0;

  for (const bank of filteredBankExpenses) {
    bankExpenseTotalCents += bank.absAmountCents;
    if (bank.accountTab === 'Puja') {
      bankPujaExpenseCount++;
      bankPujaExpenseCents += bank.absAmountCents;
    } else {
      bankRegularExpenseCount++;
      bankRegularExpenseCents += bank.absAmountCents;
    }
    if (bank.isLinked) {
      bankLinkedCount++;
      bankLinkedCents += bank.absAmountCents;
    } else {
      bankUnlinkedCount++;
      bankUnlinkedCents += bank.absAmountCents;
      if (bank.accountTab === 'Puja') {
        bankPujaUnlinkedCount++;
        bankPujaUnlinkedCents += bank.absAmountCents;
      } else {
        bankRegularUnlinkedCount++;
        bankRegularUnlinkedCents += bank.absAmountCents;
      }
    }
  }

  let incomeTotalCents = 0;
  let incomeLinkedCount = 0;
  let incomeLinkedCents = 0;
  let incomeUnlinkedCount = 0;
  let incomeUnlinkedCents = 0;

  for (const inc of filteredIncomes) {
    incomeTotalCents += inc.amountCents;
    if (inc.isLinked) {
      incomeLinkedCount++;
      incomeLinkedCents += inc.amountCents;
    } else {
      incomeUnlinkedCount++;
      incomeUnlinkedCents += inc.amountCents;
    }
  }

  let bankIncomeCount = 0;
  let bankIncomeTotalCents = 0;
  let bankPujaIncomeCount = 0;
  let bankPujaIncomeCents = 0;
  let bankRegularIncomeCount = 0;
  let bankRegularIncomeCents = 0;
  let bankIncomeLinkedCount = 0;
  let bankIncomeLinkedCents = 0;
  let bankIncomeUnlinkedCount = 0;
  let bankIncomeUnlinkedCents = 0;
  let bankPujaIncomeUnlinkedCount = 0;
  let bankPujaIncomeUnlinkedCents = 0;
  let bankRegularIncomeUnlinkedCount = 0;
  let bankRegularIncomeUnlinkedCents = 0;

  for (const bank of filteredBankIncomes) {
    bankIncomeCount++;
    bankIncomeTotalCents += bank.absAmountCents;
    if (bank.accountTab === 'Puja') {
      bankPujaIncomeCount++;
      bankPujaIncomeCents += bank.absAmountCents;
    } else {
      bankRegularIncomeCount++;
      bankRegularIncomeCents += bank.absAmountCents;
    }
    if (bank.isLinked) {
      bankIncomeLinkedCount++;
      bankIncomeLinkedCents += bank.absAmountCents;
    } else {
      bankIncomeUnlinkedCount++;
      bankIncomeUnlinkedCents += bank.absAmountCents;
      if (bank.accountTab === 'Puja') {
        bankPujaIncomeUnlinkedCount++;
        bankPujaIncomeUnlinkedCents += bank.absAmountCents;
      } else {
        bankRegularIncomeUnlinkedCount++;
        bankRegularIncomeUnlinkedCents += bank.absAmountCents;
      }
    }
  }

  // Comparative Category & Sub-Category breakdown (Expense Ledger + Bank Ledger)
  interface SubAccum {
    subCategory: string;
    count: number;
    totalCents: number;
    paidCents: number;
    pendingCents: number;
    unlinkedCount: number;
    unlinkedCents: number;
  }
  interface CatAccum {
    category: string;
    budgetCents: number;
    count: number;
    totalCents: number;
    paidCents: number;
    pendingCents: number;
    unlinkedCount: number;
    unlinkedCents: number;
    bankCount: number;
    bankTotalCents: number;
    bankLinkedCount: number;
    bankLinkedCents: number;
    bankUnlinkedCount: number;
    bankUnlinkedCents: number;
    subMap: Map<string, SubAccum>;
  }

  const canonicalCategoryByLower = new Map<string, string>();
  for (const cat of snapshot.categories) {
    const trimmed = cat.trim();
    if (trimmed && !canonicalCategoryByLower.has(trimmed.toLowerCase())) {
      canonicalCategoryByLower.set(trimmed.toLowerCase(), trimmed);
    }
  }
  canonicalCategoryByLower.set('uncategorized', 'Uncategorized');

  const resolveCategoryBucket = (rawCategory: string): { key: string; label: string } => {
    const trimmed = rawCategory.trim();
    if (!trimmed) {
      return { key: 'uncategorized', label: 'Uncategorized' };
    }
    const key = trimmed.toLowerCase();
    return {
      key,
      label: canonicalCategoryByLower.get(key) ?? trimmed,
    };
  };

  const catMap = new Map<string, CatAccum>();
  const ensureCatEntry = (rawCategory: string): CatAccum => {
    const { key, label } = resolveCategoryBucket(rawCategory);
    let entry = catMap.get(key);
    if (!entry) {
      entry = {
        category: label,
        budgetCents: 0,
        count: 0,
        totalCents: 0,
        paidCents: 0,
        pendingCents: 0,
        unlinkedCount: 0,
        unlinkedCents: 0,
        bankCount: 0,
        bankTotalCents: 0,
        bankLinkedCount: 0,
        bankLinkedCents: 0,
        bankUnlinkedCount: 0,
        bankUnlinkedCents: 0,
        subMap: new Map<string, SubAccum>(),
      };
      catMap.set(key, entry);
    }
    return entry;
  };

  for (const budgetRow of snapshot.categoryBudgets ?? []) {
    const trimmedBudgetCat = budgetRow.category.trim();
    if (!trimmedBudgetCat) continue;
    const cents = Number.isFinite(budgetRow.budgetCents)
      ? Math.round(budgetRow.budgetCents)
      : Math.round((budgetRow.budgetUsd ?? 0) * 100);
    if (cents === 0 && !catMap.has(resolveCategoryBucket(trimmedBudgetCat).key)) {
      continue;
    }
    const entry = ensureCatEntry(trimmedBudgetCat);
    entry.budgetCents += cents;
  }

  for (const exp of filteredExpenses) {
    const entry = ensureCatEntry(exp.category);
    const sub = exp.subCategory.trim() || 'Unspecified';

    entry.count++;
    entry.totalCents += exp.amountCents;
    if (exp.normalizedStatus === 'Paid') entry.paidCents += exp.amountCents;
    if (exp.normalizedStatus === 'Pending') entry.pendingCents += exp.amountCents;
    if (!exp.isLinked) {
      entry.unlinkedCount++;
      entry.unlinkedCents += exp.amountCents;
    }

    let subEntry = entry.subMap.get(sub);
    if (!subEntry) {
      subEntry = {
        subCategory: sub,
        count: 0,
        totalCents: 0,
        paidCents: 0,
        pendingCents: 0,
        unlinkedCount: 0,
        unlinkedCents: 0,
      };
      entry.subMap.set(sub, subEntry);
    }
    subEntry.count++;
    subEntry.totalCents += exp.amountCents;
    if (exp.normalizedStatus === 'Paid') subEntry.paidCents += exp.amountCents;
    if (exp.normalizedStatus === 'Pending') subEntry.pendingCents += exp.amountCents;
    if (!exp.isLinked) {
      subEntry.unlinkedCount++;
      subEntry.unlinkedCents += exp.amountCents;
    }
  }

  for (const bank of filteredBankExpenses) {
    const trimmedBankCategory = bank.category.trim();
    if (!trimmedBankCategory || isUncategorizedCategory(trimmedBankCategory)) {
      continue;
    }
    const entry = ensureCatEntry(trimmedBankCategory);
    entry.bankCount++;
    entry.bankTotalCents += bank.absAmountCents;
    if (bank.isLinked) {
      entry.bankLinkedCount++;
      entry.bankLinkedCents += bank.absAmountCents;
    } else {
      entry.bankUnlinkedCount++;
      entry.bankUnlinkedCents += bank.absAmountCents;
    }
  }

  const categoryBreakdown: CategoryBreakdownItem[] = Array.from(catMap.values())
    .map((c) => {
      const varianceCents = c.totalCents - c.bankTotalCents;
      const overUnderCents = c.budgetCents - c.totalCents;
      return {
        category: c.category,
        budgetCents: c.budgetCents,
        budgetUsd: centsToUsd(c.budgetCents),
        overUnderCents,
        overUnderUsd: centsToUsd(overUnderCents),
        count: c.count,
        totalCents: c.totalCents,
        totalUsd: centsToUsd(c.totalCents),
        paidCents: c.paidCents,
        paidUsd: centsToUsd(c.paidCents),
        pendingCents: c.pendingCents,
        pendingUsd: centsToUsd(c.pendingCents),
        unlinkedCount: c.unlinkedCount,
        unlinkedCents: c.unlinkedCents,
        unlinkedUsd: centsToUsd(c.unlinkedCents),
        bankCount: c.bankCount,
        bankTotalCents: c.bankTotalCents,
        bankTotalUsd: centsToUsd(c.bankTotalCents),
        bankLinkedCount: c.bankLinkedCount,
        bankLinkedCents: c.bankLinkedCents,
        bankLinkedUsd: centsToUsd(c.bankLinkedCents),
        bankUnlinkedCount: c.bankUnlinkedCount,
        bankUnlinkedCents: c.bankUnlinkedCents,
        bankUnlinkedUsd: centsToUsd(c.bankUnlinkedCents),
        varianceCents,
        varianceUsd: centsToUsd(varianceCents),
        subCategories: Array.from(c.subMap.values())
          .map((s) => ({
            subCategory: s.subCategory,
            count: s.count,
            totalCents: s.totalCents,
            totalUsd: centsToUsd(s.totalCents),
            paidUsd: centsToUsd(s.paidCents),
            pendingUsd: centsToUsd(s.pendingCents),
            unlinkedCount: s.unlinkedCount,
            unlinkedUsd: centsToUsd(s.unlinkedCents),
          }))
          .sort((a, b) => b.totalCents - a.totalCents),
      };
    })
    .sort((a, b) => {
      const maxDiff =
        Math.max(b.totalCents, b.bankTotalCents, b.budgetCents) -
        Math.max(a.totalCents, a.bankTotalCents, a.budgetCents);
      if (maxDiff !== 0) return maxDiff;
      const sumDiff =
        b.totalCents + b.bankTotalCents + b.budgetCents -
        (a.totalCents + a.bankTotalCents + a.budgetCents);
      if (sumDiff !== 0) return sumDiff;
      return a.category.localeCompare(b.category);
    });

  // Comparative Income Category & Sub-Category breakdown (Income Ledger + Bank Income)
  interface IncomeSubAccum {
    subCategory: string;
    count: number;
    totalCents: number;
    linkedCount: number;
    linkedCents: number;
    unlinkedCount: number;
    unlinkedCents: number;
  }
  interface IncomeCatAccum {
    category: string;
    budgetCents: number;
    count: number;
    totalCents: number;
    linkedCount: number;
    linkedCents: number;
    unlinkedCount: number;
    unlinkedCents: number;
    bankCount: number;
    bankTotalCents: number;
    bankLinkedCount: number;
    bankLinkedCents: number;
    bankUnlinkedCount: number;
    bankUnlinkedCents: number;
    subMap: Map<string, IncomeSubAccum>;
  }

  const canonicalIncomeCategoryByLower = new Map<string, string>();
  for (const cat of snapshot.incomeCategories ?? []) {
    const trimmed = cat.trim();
    if (trimmed && !canonicalIncomeCategoryByLower.has(trimmed.toLowerCase())) {
      canonicalIncomeCategoryByLower.set(trimmed.toLowerCase(), trimmed);
    }
  }
  canonicalIncomeCategoryByLower.set('uncategorized', 'Uncategorized');

  const resolveIncomeCategoryBucket = (rawCategory: string): { key: string; label: string } => {
    const trimmed = rawCategory.trim();
    if (!trimmed) {
      return { key: 'uncategorized', label: 'Uncategorized' };
    }
    const key = trimmed.toLowerCase();
    return {
      key,
      label: canonicalIncomeCategoryByLower.get(key) ?? trimmed,
    };
  };

  const incCatMap = new Map<string, IncomeCatAccum>();
  const ensureIncomeCatEntry = (rawCategory: string): IncomeCatAccum => {
    const { key, label } = resolveIncomeCategoryBucket(rawCategory);
    let entry = incCatMap.get(key);
    if (!entry) {
      entry = {
        category: label,
        budgetCents: 0,
        count: 0,
        totalCents: 0,
        linkedCount: 0,
        linkedCents: 0,
        unlinkedCount: 0,
        unlinkedCents: 0,
        bankCount: 0,
        bankTotalCents: 0,
        bankLinkedCount: 0,
        bankLinkedCents: 0,
        bankUnlinkedCount: 0,
        bankUnlinkedCents: 0,
        subMap: new Map<string, IncomeSubAccum>(),
      };
      incCatMap.set(key, entry);
    }
    return entry;
  };

  for (const budgetRow of snapshot.incomeCategoryBudgets ?? []) {
    const trimmedBudgetCat = budgetRow.category.trim();
    if (!trimmedBudgetCat) continue;
    const cents = Number.isFinite(budgetRow.budgetCents)
      ? Math.round(budgetRow.budgetCents)
      : Math.round((budgetRow.budgetUsd ?? 0) * 100);
    if (cents === 0 && !incCatMap.has(resolveIncomeCategoryBucket(trimmedBudgetCat).key)) {
      continue;
    }
    const entry = ensureIncomeCatEntry(trimmedBudgetCat);
    entry.budgetCents += cents;
  }

  for (const inc of filteredIncomes) {
    const entry = ensureIncomeCatEntry(inc.category);
    const sub = inc.subCategory.trim() || 'Unspecified';

    entry.count++;
    entry.totalCents += inc.amountCents;
    if (inc.isLinked) {
      entry.linkedCount++;
      entry.linkedCents += inc.amountCents;
    } else {
      entry.unlinkedCount++;
      entry.unlinkedCents += inc.amountCents;
    }

    let subEntry = entry.subMap.get(sub);
    if (!subEntry) {
      subEntry = {
        subCategory: sub,
        count: 0,
        totalCents: 0,
        linkedCount: 0,
        linkedCents: 0,
        unlinkedCount: 0,
        unlinkedCents: 0,
      };
      entry.subMap.set(sub, subEntry);
    }
    subEntry.count++;
    subEntry.totalCents += inc.amountCents;
    if (inc.isLinked) {
      subEntry.linkedCount++;
      subEntry.linkedCents += inc.amountCents;
    } else {
      subEntry.unlinkedCount++;
      subEntry.unlinkedCents += inc.amountCents;
    }
  }

  for (const bank of filteredBankIncomes) {
    const trimmedBankCategory = bank.category.trim();
    if (!trimmedBankCategory || isUncategorizedCategory(trimmedBankCategory)) {
      continue;
    }
    const entry = ensureIncomeCatEntry(trimmedBankCategory);
    entry.bankCount++;
    entry.bankTotalCents += bank.absAmountCents;
    if (bank.isLinked) {
      entry.bankLinkedCount++;
      entry.bankLinkedCents += bank.absAmountCents;
    } else {
      entry.bankUnlinkedCount++;
      entry.bankUnlinkedCents += bank.absAmountCents;
    }
  }

  const incomeCategoryBreakdown: IncomeCategoryBreakdownItem[] = Array.from(incCatMap.values())
    .map((c) => {
      const varianceCents = c.totalCents - c.bankTotalCents;
      // For Income: Actual - Budget (positive = exceeded target / favorable; negative = shortfall)
      const overUnderCents = c.totalCents - c.budgetCents;
      return {
        category: c.category,
        budgetCents: c.budgetCents,
        budgetUsd: centsToUsd(c.budgetCents),
        overUnderCents,
        overUnderUsd: centsToUsd(overUnderCents),
        count: c.count,
        totalCents: c.totalCents,
        totalUsd: centsToUsd(c.totalCents),
        linkedCount: c.linkedCount,
        linkedCents: c.linkedCents,
        linkedUsd: centsToUsd(c.linkedCents),
        unlinkedCount: c.unlinkedCount,
        unlinkedCents: c.unlinkedCents,
        unlinkedUsd: centsToUsd(c.unlinkedCents),
        bankCount: c.bankCount,
        bankTotalCents: c.bankTotalCents,
        bankTotalUsd: centsToUsd(c.bankTotalCents),
        bankLinkedCount: c.bankLinkedCount,
        bankLinkedCents: c.bankLinkedCents,
        bankLinkedUsd: centsToUsd(c.bankLinkedCents),
        bankUnlinkedCount: c.bankUnlinkedCount,
        bankUnlinkedCents: c.bankUnlinkedCents,
        bankUnlinkedUsd: centsToUsd(c.bankUnlinkedCents),
        varianceCents,
        varianceUsd: centsToUsd(varianceCents),
        subCategories: Array.from(c.subMap.values())
          .map((s) => ({
            subCategory: s.subCategory,
            count: s.count,
            totalCents: s.totalCents,
            totalUsd: centsToUsd(s.totalCents),
            linkedCount: s.linkedCount,
            linkedUsd: centsToUsd(s.linkedCents),
            unlinkedCount: s.unlinkedCount,
            unlinkedUsd: centsToUsd(s.unlinkedCents),
          }))
          .sort((a, b) => b.totalCents - a.totalCents),
      };
    })
    .sort((a, b) => {
      const maxDiff =
        Math.max(b.totalCents, b.bankTotalCents, b.budgetCents) -
        Math.max(a.totalCents, a.bankTotalCents, a.budgetCents);
      if (maxDiff !== 0) return maxDiff;
      const sumDiff =
        b.totalCents + b.bankTotalCents + b.budgetCents -
        (a.totalCents + a.bankTotalCents + a.budgetCents);
      if (sumDiff !== 0) return sumDiff;
      return a.category.localeCompare(b.category);
    });

  // Source breakdown (Bank Expenses)
  const sourceMap = new Map<
    string,
    {
      source: string;
      totalCount: number;
      totalCents: number;
      linkedCount: number;
      linkedCents: number;
      unlinkedCount: number;
      unlinkedCents: number;
    }
  >();

  for (const bank of filteredBankExpenses) {
    const src = bank.source || 'Other';
    let entry = sourceMap.get(src);
    if (!entry) {
      entry = {
        source: src,
        totalCount: 0,
        totalCents: 0,
        linkedCount: 0,
        linkedCents: 0,
        unlinkedCount: 0,
        unlinkedCents: 0,
      };
      sourceMap.set(src, entry);
    }
    entry.totalCount++;
    entry.totalCents += bank.absAmountCents;
    if (bank.isLinked) {
      entry.linkedCount++;
      entry.linkedCents += bank.absAmountCents;
    } else {
      entry.unlinkedCount++;
      entry.unlinkedCents += bank.absAmountCents;
    }
  }

  const sourceBreakdown: SourceBreakdownItem[] = Array.from(sourceMap.values())
    .map((s) => ({
      ...s,
      totalUsd: centsToUsd(s.totalCents),
      linkedUsd: centsToUsd(s.linkedCents),
      unlinkedUsd: centsToUsd(s.unlinkedCents),
    }))
    .sort((a, b) => b.totalCents - a.totalCents);

  const unlinkedBankBySource = sourceBreakdown
    .filter((s) => s.unlinkedCount > 0)
    .sort((a, b) => b.unlinkedCents - a.unlinkedCents);

  const unlinkedExpenseByCategory = categoryBreakdown
    .filter((c) => c.unlinkedCount > 0)
    .sort((a, b) => b.unlinkedCents - a.unlinkedCents);

  // Puja vs Regular comparison
  const ledgerSplit = (['Puja', 'Regular'] as AccountType[]).map((ledger) => {
    const exps = filteredExpenses.filter((e) => e.ledgerGroup === ledger);
    const banks = filteredBankExpenses.filter((b) => b.accountTab === ledger);
    const expTotal = exps.reduce((sum, e) => sum + e.amountCents, 0);
    const paid = exps
      .filter((e) => e.normalizedStatus === 'Paid')
      .reduce((sum, e) => sum + e.amountCents, 0);
    const pending = exps
      .filter((e) => e.normalizedStatus === 'Pending')
      .reduce((sum, e) => sum + e.amountCents, 0);
    const bankTotal = banks.reduce((sum, b) => sum + b.absAmountCents, 0);
    const unlinkedBank = banks
      .filter((b) => !b.isLinked)
      .reduce((sum, b) => sum + b.absAmountCents, 0);
    const unlinkedExp = exps
      .filter((e) => !e.isLinked)
      .reduce((sum, e) => sum + e.amountCents, 0);

    return {
      ledger,
      expenseLedgerUsd: centsToUsd(expTotal),
      bankExpenseUsd: centsToUsd(bankTotal),
      paidUsd: centsToUsd(paid),
      pendingUsd: centsToUsd(pending),
      unlinkedBankUsd: centsToUsd(unlinkedBank),
      unlinkedExpenseUsd: centsToUsd(unlinkedExp),
    };
  });

  // Monthly Trend
  const monthMap = new Map<
    string,
    {
      month: string;
      expenseLedgerCents: number;
      bankExpenseCents: number;
      paidCents: number;
      pendingCents: number;
    }
  >();

  const ensureMonth = (dateStr: string) => {
    const m = /^(\d{4}-\d{2})/.exec(dateStr.trim());
    const key = m ? m[1] : null;
    if (!key) return null;
    let entry = monthMap.get(key);
    if (!entry) {
      entry = {
        month: key,
        expenseLedgerCents: 0,
        bankExpenseCents: 0,
        paidCents: 0,
        pendingCents: 0,
      };
      monthMap.set(key, entry);
    }
    return entry;
  };

  for (const exp of filteredExpenses) {
    const entry = ensureMonth(exp.date);
    if (!entry) continue;
    entry.expenseLedgerCents += exp.amountCents;
    if (exp.normalizedStatus === 'Paid') entry.paidCents += exp.amountCents;
    if (exp.normalizedStatus === 'Pending') entry.pendingCents += exp.amountCents;
  }

  for (const bank of filteredBankExpenses) {
    const entry = ensureMonth(bank.date);
    if (!entry) continue;
    entry.bankExpenseCents += bank.absAmountCents;
  }

  const monthlyTrend: MonthlyTrendItem[] = Array.from(monthMap.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      expenseLedgerUsd: centsToUsd(m.expenseLedgerCents),
      bankExpenseUsd: centsToUsd(m.bankExpenseCents),
      paidUsd: centsToUsd(m.paidCents),
      pendingUsd: centsToUsd(m.pendingCents),
    }));

  const bankMatchRatePct =
    filteredBankExpenses.length > 0
      ? Math.round((bankLinkedCount / filteredBankExpenses.length) * 1000) / 10
      : 0;

  const expenseMatchRatePct =
    filteredExpenses.length > 0
      ? Math.round((expenseLinkedCount / filteredExpenses.length) * 1000) / 10
      : 0;

  return {
    kpis: {
      expenseCount: filteredExpenses.length,
      expenseTotalCents,
      expenseTotalUsd: centsToUsd(expenseTotalCents),
      paidCount,
      paidCents,
      paidUsd: centsToUsd(paidCents),
      pendingCount,
      pendingCents,
      pendingUsd: centsToUsd(pendingCents),
      acceptedCount,
      acceptedCents,
      acceptedUsd: centsToUsd(acceptedCents),
      bankExpenseCount: filteredBankExpenses.length,
      bankExpenseTotalCents,
      bankExpenseTotalUsd: centsToUsd(bankExpenseTotalCents),
      bankPujaExpenseCount,
      bankPujaExpenseCents,
      bankPujaExpenseUsd: centsToUsd(bankPujaExpenseCents),
      bankRegularExpenseCount,
      bankRegularExpenseCents,
      bankRegularExpenseUsd: centsToUsd(bankRegularExpenseCents),
      bankIncomeCount,
      bankIncomeTotalCents,
      bankIncomeTotalUsd: centsToUsd(bankIncomeTotalCents),
      bankPujaIncomeCount,
      bankPujaIncomeCents,
      bankPujaIncomeUsd: centsToUsd(bankPujaIncomeCents),
      bankRegularIncomeCount,
      bankRegularIncomeCents,
      bankRegularIncomeUsd: centsToUsd(bankRegularIncomeCents),
      bankIncomeLinkedCount,
      bankIncomeLinkedUsd: centsToUsd(bankIncomeLinkedCents),
      bankIncomeUnlinkedCount,
      bankIncomeUnlinkedCents,
      bankIncomeUnlinkedUsd: centsToUsd(bankIncomeUnlinkedCents),
      bankPujaIncomeUnlinkedCount,
      bankPujaIncomeUnlinkedCents,
      bankPujaIncomeUnlinkedUsd: centsToUsd(bankPujaIncomeUnlinkedCents),
      bankRegularIncomeUnlinkedCount,
      bankRegularIncomeUnlinkedCents,
      bankRegularIncomeUnlinkedUsd: centsToUsd(bankRegularIncomeUnlinkedCents),
      incomeCount: filteredIncomes.length,
      incomeTotalCents,
      incomeTotalUsd: centsToUsd(incomeTotalCents),
      incomeLinkedCount,
      incomeLinkedUsd: centsToUsd(incomeLinkedCents),
      incomeUnlinkedCount,
      incomeUnlinkedCents,
      incomeUnlinkedUsd: centsToUsd(incomeUnlinkedCents),
      bankLinkedCount,
      bankLinkedUsd: centsToUsd(bankLinkedCents),
      bankUnlinkedCount,
      bankUnlinkedCents,
      bankUnlinkedUsd: centsToUsd(bankUnlinkedCents),
      bankPujaUnlinkedCount,
      bankPujaUnlinkedCents,
      bankPujaUnlinkedUsd: centsToUsd(bankPujaUnlinkedCents),
      bankRegularUnlinkedCount,
      bankRegularUnlinkedCents,
      bankRegularUnlinkedUsd: centsToUsd(bankRegularUnlinkedCents),
      expenseLinkedCount,
      expenseLinkedUsd: centsToUsd(expenseLinkedCents),
      expenseUnlinkedCount,
      expenseUnlinkedCents,
      expenseUnlinkedUsd: centsToUsd(expenseUnlinkedCents),
      bankMatchRatePct,
      expenseMatchRatePct,
    },
    ledgerSplit,
    categoryBreakdown,
    incomeCategoryBreakdown,
    sourceBreakdown,
    unlinkedBankBySource,
    unlinkedExpenseByCategory,
    monthlyTrend,
    filteredExpenses,
    filteredBankExpenses,
    filteredIncomes,
    filteredBankIncomes,
  };
}

export const INCOME_CATEGORY_COMPARISON_CSV_COLUMNS = [
  'Category',
  'Budget',
  'Over \\ Under',
  'Income Ledger',
  'Income Count',
  'Bank Ledger',
  'Bank Count',
  'Diff (Inc - Bank)',
];

export function buildIncomeCategoryComparisonCsvRows(
  items: IncomeCategoryBreakdownItem[]
): Array<Record<string, string | number>> {
  let totalBudgetCents = 0;
  let totalIncCents = 0;
  let totalIncCount = 0;
  let totalBankCents = 0;
  let totalBankCount = 0;

  const rows: Array<Record<string, string | number>> = items.map((item) => {
    totalBudgetCents += item.budgetCents;
    totalIncCents += item.totalCents;
    totalIncCount += item.count;
    totalBankCents += item.bankTotalCents;
    totalBankCount += item.bankCount;
    return {
      Category: item.category,
      Budget: item.budgetUsd.toFixed(2),
      'Over \\ Under': item.overUnderUsd.toFixed(2),
      'Income Ledger': item.totalUsd.toFixed(2),
      'Income Count': item.count,
      'Bank Ledger': item.bankTotalUsd.toFixed(2),
      'Bank Count': item.bankCount,
      'Diff (Inc - Bank)': item.varianceUsd.toFixed(2),
    };
  });

  if (items.length > 0) {
    const totalOverUnderCents = totalIncCents - totalBudgetCents;
    const totalDiffCents = totalIncCents - totalBankCents;
    rows.push({
      Category: `Total (${items.length} categories)`,
      Budget: centsToUsd(totalBudgetCents).toFixed(2),
      'Over \\ Under': centsToUsd(totalOverUnderCents).toFixed(2),
      'Income Ledger': centsToUsd(totalIncCents).toFixed(2),
      'Income Count': totalIncCount,
      'Bank Ledger': centsToUsd(totalBankCents).toFixed(2),
      'Bank Count': totalBankCount,
      'Diff (Inc - Bank)': centsToUsd(totalDiffCents).toFixed(2),
    });
  }

  return rows;
}

export const CATEGORY_COMPARISON_CSV_COLUMNS = [
  'Category',
  'Budget',
  'Over \\ Under',
  'Expense Ledger',
  'Expense Count',
  'Bank Ledger',
  'Bank Count',
  'Diff (Exp - Bank)',
];

export function buildCategoryComparisonCsvRows(
  items: CategoryBreakdownItem[]
): Array<Record<string, string | number>> {
  let totalBudgetCents = 0;
  let totalExpCents = 0;
  let totalExpCount = 0;
  let totalBankCents = 0;
  let totalBankCount = 0;

  const rows: Array<Record<string, string | number>> = items.map((item) => {
    totalBudgetCents += item.budgetCents;
    totalExpCents += item.totalCents;
    totalExpCount += item.count;
    totalBankCents += item.bankTotalCents;
    totalBankCount += item.bankCount;
    return {
      Category: item.category,
      Budget: item.budgetUsd.toFixed(2),
      'Over \\ Under': item.overUnderUsd.toFixed(2),
      'Expense Ledger': item.totalUsd.toFixed(2),
      'Expense Count': item.count,
      'Bank Ledger': item.bankTotalUsd.toFixed(2),
      'Bank Count': item.bankCount,
      'Diff (Exp - Bank)': item.varianceUsd.toFixed(2),
    };
  });

  if (items.length > 0) {
    const totalOverUnderCents = totalBudgetCents - totalExpCents;
    const totalDiffCents = totalExpCents - totalBankCents;
    rows.push({
      Category: `Total (${items.length} categories)`,
      Budget: centsToUsd(totalBudgetCents).toFixed(2),
      'Over \\ Under': centsToUsd(totalOverUnderCents).toFixed(2),
      'Expense Ledger': centsToUsd(totalExpCents).toFixed(2),
      'Expense Count': totalExpCount,
      'Bank Ledger': centsToUsd(totalBankCents).toFixed(2),
      'Bank Count': totalBankCount,
      'Diff (Exp - Bank)': centsToUsd(totalDiffCents).toFixed(2),
    });
  }

  return rows;
}

export function exportRowsToCsv(
  fileName: string,
  columns: string[],
  rows: Array<Record<string, string | number>>
): void {
  const escapeCell = (val: string | number | undefined | null): string => {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [
    columns.map((c) => escapeCell(c)).join(','),
    ...rows.map((r) => columns.map((c) => escapeCell(r[c])).join(',')),
  ];

  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
