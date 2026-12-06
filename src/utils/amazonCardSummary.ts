import type { AmazonOrderRecord } from '../types/amazon.ts';
import { toCents } from './reconAllocations.ts';

export interface AmazonCardGroupIdentity {
  key: string;
  label: string;
  kind: 'card' | 'giftcard' | 'other' | 'unspecified';
}

export interface AmazonCardSummary {
  key: string;
  label: string;
  kind: 'card' | 'giftcard' | 'other' | 'unspecified';
  totalExpenseCents: number;
  totalExpense: number;
  returnIncomeCents: number;
  returnIncome: number;
  transactionCount: number;
  distinctOrderCount: number;
  bankReconciledCount: number;
  bankReconciledExpenseCents: number;
  bankReconciledExpense: number;
  expenseReconciledCount: number;
  expenseReconciledExpenseCents: number;
  expenseReconciledExpense: number;
}

const CARD_NETWORK_OR_DEBIT_REGEX =
  /\b(debit|credit|visa|mastercard|master\s*card|amex|american\s*express|discover|wells\s*fargo|chase|citi|capital\s*one|bank)\b/i;

/**
 * Normalizes an Amazon Payment Method value into a canonical card bucket
 * such as "CARD9130", "CARD7574", "CARD9639", "CARD8654", or "GiftCard".
 */
export function resolveAmazonCardGroup(rawPaymentMethod: string | undefined | null): AmazonCardGroupIdentity {
  const trimmed = String(rawPaymentMethod ?? '').trim();
  if (!trimmed) {
    return { key: 'Unspecified', label: 'Unspecified', kind: 'unspecified' };
  }

  const lower = trimmed.toLowerCase();
  const mentionsGift = /\bgift\s*card\b|\bgiftcard\b|\bgift\s+balance\b|\bgift\b/i.test(lower);
  const mentionsCardBrand = CARD_NETWORK_OR_DEBIT_REGEX.test(lower);

  // Pure Gift Card payments (no debit/credit card network mentioned)
  if (mentionsGift && !mentionsCardBrand && !/\bcard\s*[-#]?\s*\d{4}\b/i.test(trimmed)) {
    return { key: 'GiftCard', label: 'GiftCard', kind: 'giftcard' };
  }

  // Explicit "CARD9130" or "Card 9130"
  const explicitCardMatch = /\bcard\s*[-#]?\s*(\d{4})\b/i.exec(trimmed);
  if (explicitCardMatch) {
    const label = `CARD${explicitCardMatch[1]}`;
    return { key: label, label, kind: 'card' };
  }

  // Patterns like "Debit ... 9130", "Visa ending in 7574", "•••• 9639", "x8654"
  const maskedDigitsMatch =
    /(?:ending\s*(?:in)?\s*[:#-]?\s*|[•*…]{2,}\s*|\.{2,}\s*|\bx\s*)(\d{4})\b/i.exec(trimmed);
  if (maskedDigitsMatch) {
    const label = `CARD${maskedDigitsMatch[1]}`;
    return { key: label, label, kind: 'card' };
  }

  // Exact 4-digit card suffix entered directly (e.g. "9130")
  if (/^\d{4}$/.test(trimmed)) {
    const label = `CARD${trimmed}`;
    return { key: label, label, kind: 'card' };
  }

  // Fallback: any debit/credit/bank card label containing a standalone 4-digit number
  if (mentionsCardBrand || /\bcard\b/i.test(lower)) {
    const fourDigitMatches = trimmed.match(/(?<!\d)\d{4}(?!\d)/g);
    if (fourDigitMatches && fourDigitMatches.length > 0) {
      const last4 = fourDigitMatches[fourDigitMatches.length - 1];
      const label = `CARD${last4}`;
      return { key: label, label, kind: 'card' };
    }
  }

  if (mentionsGift) {
    return { key: 'GiftCard', label: 'GiftCard', kind: 'giftcard' };
  }

  return {
    key: trimmed.toLowerCase(),
    label: trimmed,
    kind: 'other',
  };
}

function getRecordLineAmountCents(rec: AmazonOrderRecord): number {
  const lineValue =
    rec.total !== null
      ? rec.total
      : rec.itemPrice !== null
        ? rec.itemPrice * (rec.quantity ?? 1)
        : 0;
  return toCents(Math.abs(lineValue));
}

/**
 * Aggregates active (non-duplicate) Amazon Ledger records into per-card summaries.
 * Returned items count as return income (excluded from Total Expense, matching KPI totals).
 */
export function computeAmazonCardSummaries(records: AmazonOrderRecord[]): AmazonCardSummary[] {
  interface MutableBucket {
    identity: AmazonCardGroupIdentity;
    totalExpenseCents: number;
    returnIncomeCents: number;
    transactionCount: number;
    distinctOrders: Set<string>;
    bankReconciledCount: number;
    bankReconciledExpenseCents: number;
    expenseReconciledCount: number;
    expenseReconciledExpenseCents: number;
  }

  const buckets = new Map<string, MutableBucket>();

  for (const rec of records) {
    if (rec.isDuplicate) continue;

    const identity = resolveAmazonCardGroup(rec.paymentMethod);
    let bucket = buckets.get(identity.key);
    if (!bucket) {
      bucket = {
        identity,
        totalExpenseCents: 0,
        returnIncomeCents: 0,
        transactionCount: 0,
        distinctOrders: new Set<string>(),
        bankReconciledCount: 0,
        bankReconciledExpenseCents: 0,
        expenseReconciledCount: 0,
        expenseReconciledExpenseCents: 0,
      };
      buckets.set(identity.key, bucket);
    }

    bucket.transactionCount += 1;
    const orderNum = (rec.orderNumber ?? '').trim().toUpperCase();
    if (orderNum) {
      bucket.distinctOrders.add(orderNum);
    }

    const lineCents = getRecordLineAmountCents(rec);
    const isReturned = rec.status === 'Returned';
    if (isReturned) {
      bucket.returnIncomeCents += lineCents;
    } else {
      bucket.totalExpenseCents += lineCents;
    }

    const hasBankRecon = (rec.bankId ?? '').trim() !== '';
    if (hasBankRecon) {
      bucket.bankReconciledCount += 1;
      if (!isReturned) {
        bucket.bankReconciledExpenseCents += lineCents;
      }
    }

    const hasExpenseRecon = (rec.expId ?? '').trim() !== '';
    if (hasExpenseRecon) {
      bucket.expenseReconciledCount += 1;
      if (!isReturned) {
        bucket.expenseReconciledExpenseCents += lineCents;
      }
    }
  }

  const summaries: AmazonCardSummary[] = Array.from(buckets.values()).map((b) => ({
    key: b.identity.key,
    label: b.identity.label,
    kind: b.identity.kind,
    totalExpenseCents: b.totalExpenseCents,
    totalExpense: b.totalExpenseCents / 100,
    returnIncomeCents: b.returnIncomeCents,
    returnIncome: b.returnIncomeCents / 100,
    transactionCount: b.transactionCount,
    distinctOrderCount: b.distinctOrders.size,
    bankReconciledCount: b.bankReconciledCount,
    bankReconciledExpenseCents: b.bankReconciledExpenseCents,
    bankReconciledExpense: b.bankReconciledExpenseCents / 100,
    expenseReconciledCount: b.expenseReconciledCount,
    expenseReconciledExpenseCents: b.expenseReconciledExpenseCents,
    expenseReconciledExpense: b.expenseReconciledExpenseCents / 100,
  }));

  return summaries.sort((a, b) => {
    // Keep Unspecified at the end so real payment cards stay first
    if (a.kind === 'unspecified' && b.kind !== 'unspecified') return 1;
    if (b.kind === 'unspecified' && a.kind !== 'unspecified') return -1;
    // Sort by Total Expense descending, then transaction count, then label
    if (b.totalExpenseCents !== a.totalExpenseCents) {
      return b.totalExpenseCents - a.totalExpenseCents;
    }
    if (b.transactionCount !== a.transactionCount) {
      return b.transactionCount - a.transactionCount;
    }
    return a.label.localeCompare(b.label);
  });
}
