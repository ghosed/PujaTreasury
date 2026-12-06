import React from 'react';
import { CreditCard, Gift, Wallet } from 'lucide-react';
import { AmazonCardSummary } from '../../utils/amazonCardSummary';

interface AmazonCardSummarySectionProps {
  summaries: AmazonCardSummary[];
  selectedCardKey: string;
  isLoading: boolean;
  onSelectCard: (cardKey: string) => void;
  onClearCardFilter: () => void;
}

function formatUsd(amount: number): string {
  return amount.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

function getCardKindSubtitle(kind: AmazonCardSummary['kind']): string {
  switch (kind) {
    case 'card':
      return 'Debit / Card';
    case 'giftcard':
      return 'Gift Balance';
    case 'unspecified':
      return 'No Method';
    default:
      return 'Payment Method';
  }
}

export const AmazonCardSummarySection: React.FC<AmazonCardSummarySectionProps> = ({
  summaries,
  selectedCardKey,
  isLoading,
  onSelectCard,
  onClearCardFilter,
}) => {
  const activeSummary =
    selectedCardKey !== 'all'
      ? summaries.find((item) => item.key === selectedCardKey) ?? null
      : null;

  if (isLoading && summaries.length === 0) {
    return (
      <section aria-label="Summary by Cards" className="space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold tracking-tight text-slate-900">
            Summary by Cards
          </h2>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-slate-200 bg-white px-4 py-3.5"
            >
              <div className="h-3.5 w-24 animate-pulse rounded bg-slate-200" />
              <div className="mt-2.5 h-6 w-28 animate-pulse rounded bg-slate-200" />
              <div className="mt-3 space-y-2 border-t border-slate-100 pt-2.5">
                <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
                <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
                <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (summaries.length === 0) {
    return null;
  }

  return (
    <section aria-label="Summary by Cards" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-slate-900">
            Summary by Cards
          </h2>
          <span className="text-xs text-slate-500">
            {summaries.length} {summaries.length === 1 ? 'card' : 'cards'} · Click a card to filter
          </span>
        </div>

        {activeSummary && (
          <button
            type="button"
            onClick={onClearCardFilter}
            className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline whitespace-nowrap shrink-0"
          >
            Filtered: {activeSummary.label} · Clear
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        {summaries.map((card) => {
          const isSelected = selectedCardKey === card.key;
          const isAllBankRecon =
            card.transactionCount > 0 &&
            card.bankReconciledCount === card.transactionCount;
          const isAllExpRecon =
            card.transactionCount > 0 &&
            card.expenseReconciledCount === card.transactionCount;

          return (
            <button
              key={card.key}
              type="button"
              onClick={() => onSelectCard(card.key)}
              aria-pressed={isSelected}
              title={
                isSelected
                  ? `Showing ${card.label} transactions. Click to clear card filter.`
                  : `Filter Amazon Ledger by ${card.label}`
              }
              className={`group flex flex-col justify-between rounded-lg border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                isSelected
                  ? 'border-teal-700 bg-teal-50/40'
                  : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50'
              }`}
            >
              <div>
                {/* Card Identifier Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {card.kind === 'giftcard' ? (
                      <Gift
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected ? 'text-teal-700' : 'text-slate-500'
                        }`}
                        aria-hidden="true"
                      />
                    ) : card.kind === 'card' ? (
                      <CreditCard
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected ? 'text-teal-700' : 'text-slate-500'
                        }`}
                        aria-hidden="true"
                      />
                    ) : (
                      <Wallet
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected ? 'text-teal-700' : 'text-slate-500'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate font-mono text-xs font-semibold text-slate-900">
                      {card.label}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] whitespace-nowrap ${
                      isSelected ? 'font-medium text-teal-800' : 'text-slate-400'
                    }`}
                  >
                    {isSelected ? 'Filtered' : getCardKindSubtitle(card.kind)}
                  </span>
                </div>

                {/* Primary Metric: Total Expense */}
                <div className="mt-2.5">
                  <div className="text-[11px] text-slate-500">Total Expense</div>
                  <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="font-mono text-xl font-bold tracking-tight text-red-700 tabular-nums">
                      {formatUsd(card.totalExpense)}
                    </span>
                    {card.returnIncome > 0 && (
                      <span className="font-mono text-[11px] font-medium text-emerald-700 tabular-nums whitespace-nowrap">
                        +{formatUsd(card.returnIncome)} ret
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Detail Metrics: Transactions, Reconciled by Bank, Reconciled by Expense */}
              <dl className="mt-3 space-y-1.5 border-t border-slate-100 pt-2.5 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500 whitespace-nowrap">Transactions</dt>
                  <dd className="font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap">
                    {card.transactionCount.toLocaleString()}
                    {card.distinctOrderCount > 0 &&
                      card.distinctOrderCount !== card.transactionCount && (
                        <span className="ml-1 font-sans text-[11px] font-normal text-slate-400">
                          ({card.distinctOrderCount}{' '}
                          {card.distinctOrderCount === 1 ? 'order' : 'orders'})
                        </span>
                      )}
                  </dd>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500 whitespace-nowrap">Reconciled by Bank</dt>
                  <dd
                    className={`flex flex-wrap items-baseline justify-end gap-x-1.5 font-mono tabular-nums ${
                      isAllBankRecon
                        ? 'font-medium text-emerald-700'
                        : card.bankReconciledCount > 0
                          ? 'font-medium text-slate-900'
                          : 'text-slate-500'
                    }`}
                  >
                    <span className="whitespace-nowrap">
                      {card.bankReconciledCount}/{card.transactionCount}
                    </span>
                    <span className="text-[11px] text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    <span className="whitespace-nowrap">
                      {formatUsd(card.bankReconciledExpense)}
                    </span>
                  </dd>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500 whitespace-nowrap">Reconciled by Expense</dt>
                  <dd
                    className={`flex flex-wrap items-baseline justify-end gap-x-1.5 font-mono tabular-nums ${
                      isAllExpRecon
                        ? 'font-medium text-emerald-700'
                        : card.expenseReconciledCount > 0
                          ? 'font-medium text-slate-900'
                          : 'text-slate-500'
                    }`}
                  >
                    <span className="whitespace-nowrap">
                      {card.expenseReconciledCount}/{card.transactionCount}
                    </span>
                    <span className="text-[11px] text-slate-400" aria-hidden="true">
                      ·
                    </span>
                    <span className="whitespace-nowrap">
                      {formatUsd(card.expenseReconciledExpense)}
                    </span>
                  </dd>
                </div>
              </dl>
            </button>
          );
        })}
      </div>
    </section>
  );
};
