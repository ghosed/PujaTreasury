import React from 'react';
import { Lock, Pencil } from 'lucide-react';
import { IncomeRecord } from '../../types/income';
import { AllocationSummary } from '../../types/reconciliation';
import { incomeRecordKey } from '../../utils/reconAllocations';
import { ReconLinkCell } from '../ReconLinkCell';
import { TablePagination } from '../TablePagination';

interface IncomeLedgerGridProps {
  records: IncomeRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onEdit: (record: IncomeRecord) => void;
  onToggleIsRecon: (record: IncomeRecord, nextValue: 'Yes' | 'No') => void;
  updatingIsReconRow: number | null;
  allocationMap?: Map<string, AllocationSummary>;
  isLoading: boolean;
}

function formatUsd(val: number): string {
  return val.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

export const IncomeLedgerGrid: React.FC<IncomeLedgerGridProps> = ({
  records,
  totalCount,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onEdit,
  onToggleIsRecon,
  updatingIsReconRow,
  allocationMap,
  isLoading,
}) => {
  if (isLoading) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-16 text-center">
        <p className="text-sm font-medium text-slate-700">Loading Income_Ledger...</p>
        <p className="mt-1 text-xs text-slate-500">
          Fetching records, LookUp dropdowns, and CatSubcat mappings from Google Sheets.
        </p>
      </div>
    );
  }

  if (totalCount === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-16 text-center">
        <p className="text-sm font-medium text-slate-700">No income records match the current view.</p>
        <p className="mt-1 text-xs text-slate-500">
          Upload an Income CSV file or click “Add Income” to populate the Income_Ledger sheet.
        </p>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageRecords = records.slice(startIdx, startIdx + pageSize);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600">
              <th className="px-3.5 py-2.5 whitespace-nowrap">Date / Inc_ID</th>
              <th className="px-3.5 py-2.5 text-right whitespace-nowrap">Amount</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Category / Sub</th>
              <th className="px-3.5 py-2.5">Description</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Status</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Puja / Mode</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Recon Source / ID</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Is_Recon</th>
              <th className="px-3.5 py-2.5 whitespace-nowrap">Notes</th>
              <th className="px-3.5 py-2.5 text-right whitespace-nowrap">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pageRecords.map((rec) => {
              const isStaged = rec.sourceOrigin === 'csv' && rec.sheetRowNumber === null;
              const statusLower = rec.status.trim().toLowerCase();
              const allocSummary = allocationMap?.get(incomeRecordKey(rec));
              const hasManagedLinks = (allocSummary?.links.length ?? 0) > 0;
              const isPartial = allocSummary?.status === 'partial';
              const isFull = allocSummary?.status === 'full';
              const isLegacyLinked = !hasManagedLinks && rec.reconSourceId.trim() !== '';
              const isLinkedLock = isFull || isPartial || isLegacyLinked;
              const effectiveIsRecon: 'Yes' | 'No' = isPartial
                ? 'No'
                : isFull || isLegacyLinked
                  ? 'Yes'
                  : rec.isRecon;
              const isUpdatingRow =
                rec.sheetRowNumber !== null && updatingIsReconRow === rec.sheetRowNumber;
              return (
                <tr
                  key={`${rec.sourceOrigin}-${rec.incId}-${rec.sheetRowNumber ?? 'staged'}`}
                  className={`transition-colors hover:bg-slate-50/80 ${
                    isStaged ? 'bg-teal-50/40' : ''
                  }`}
                >
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <div className="font-mono text-slate-900 tabular-nums">{rec.date || '—'}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-500">
                      <span>{rec.incId}</span>
                      {isStaged && (
                        <span className="font-sans font-medium text-teal-700">· Staged CSV</span>
                      )}
                    </div>
                  </td>

                  <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap tabular-nums">
                    {formatUsd(rec.amount)}
                  </td>

                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{rec.category || '—'}</div>
                    {rec.subCategory && (
                      <div className="mt-0.5 text-[11px] text-slate-500">{rec.subCategory}</div>
                    )}
                  </td>

                  <td className="max-w-[260px] px-3.5 py-2.5">
                    <div className="truncate text-slate-800" title={rec.description}>
                      {rec.description || '—'}
                    </div>
                  </td>

                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span
                      className={`font-medium ${
                        statusLower === 'received' ||
                        statusLower === 'deposited' ||
                        statusLower === 'paid' ||
                        statusLower === 'cleared'
                          ? 'text-emerald-700'
                          : statusLower === 'accepted' || statusLower === 'confirmed'
                            ? 'text-teal-700'
                            : statusLower === 'pending'
                              ? 'text-amber-700'
                              : 'text-slate-600'
                      }`}
                    >
                      {rec.status || '—'}
                    </span>
                  </td>

                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <div className="text-slate-700">{rec.puja || '—'}</div>
                    {rec.paymentMode && (
                      <div className="mt-0.5 text-[11px] text-slate-500">{rec.paymentMode}</div>
                    )}
                  </td>

                  <td className="px-3.5 py-2.5">
                    <div className="text-slate-700">{rec.reconSource || '—'}</div>
                    <div className="mt-0.5">
                      <ReconLinkCell
                        summary={allocSummary}
                        fallbackId={rec.reconSourceId}
                        partnerLabel="Bank Unique_ID"
                        linkDirection="to-bank"
                        emptyLabel=""
                      />
                    </div>
                  </td>

                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    {isStaged ? (
                      <span className="text-[11px] text-slate-400">No</span>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <select
                          aria-label={`Is_Recon for ${rec.incId}`}
                          value={effectiveIsRecon}
                          disabled={isLinkedLock || isUpdatingRow}
                          title={
                            isPartial
                              ? 'Locked to No while partially linked — finish allocating or unlink in Edit modal'
                              : isFull || isLegacyLinked
                                ? 'Locked to Yes because linked to Bank Ledger'
                                : 'Toggle reconciliation status in Income_Ledger'
                          }
                          onChange={(e) =>
                            onToggleIsRecon(rec, e.target.value === 'Yes' ? 'Yes' : 'No')
                          }
                          className={`rounded border px-1.5 py-1 text-[11px] font-medium focus:border-teal-700 focus:outline-none ${
                            isPartial
                              ? 'border-amber-200 bg-amber-50 text-amber-800'
                              : effectiveIsRecon === 'Yes'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-slate-300 bg-white text-slate-700'
                          } disabled:cursor-not-allowed disabled:opacity-75`}
                        >
                          <option value="No">No</option>
                          <option value="Yes">Yes</option>
                        </select>
                        {isLinkedLock && (
                          <Lock
                            className={`h-3 w-3 ${isPartial ? 'text-amber-600' : 'text-emerald-600'}`}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    )}
                  </td>

                  <td className="max-w-[180px] px-3.5 py-2.5">
                    <div className="truncate text-slate-600" title={rec.notes}>
                      {rec.notes || '—'}
                    </div>
                  </td>

                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    {isStaged ? (
                      <span className="text-[11px] text-slate-400">Pending sync</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onEdit(rec)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        Edit
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <TablePagination
        totalItems={totalCount}
        currentPage={safePage}
        pageSize={pageSize}
        singularLabel="income record"
        pluralLabel="income records"
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
};
