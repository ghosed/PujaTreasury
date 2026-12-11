import React from 'react';
import { FileSpreadsheet, X } from 'lucide-react';
import { IncomeMutationAction, IncomeRecord } from '../../types/income';

interface IncomeConfirmModalProps {
  action: IncomeMutationAction | null;
  spreadsheetTitle: string;
  ledgerTabName: string;
  isSubmitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function formatUsd(val: number): string {
  return val.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

function computeDiffs(original: IncomeRecord, updated: IncomeRecord) {
  const fields: Array<{ label: string; before: string; after: string }> = [
    { label: 'Date', before: original.date, after: updated.date },
    { label: 'Amount', before: formatUsd(original.amount), after: formatUsd(updated.amount) },
    { label: 'Category', before: original.category, after: updated.category },
    { label: 'Sub Category', before: original.subCategory, after: updated.subCategory },
    { label: 'Description', before: original.description, after: updated.description },
    { label: 'Status', before: original.status, after: updated.status },
    { label: 'Puja', before: original.puja, after: updated.puja },
    { label: 'Payment Mode', before: original.paymentMode, after: updated.paymentMode },
    { label: 'Recon Source', before: original.reconSource, after: updated.reconSource },
    { label: 'Recon Source_ID', before: original.reconSourceId, after: updated.reconSourceId },
    { label: 'Is_Recon', before: original.isRecon, after: updated.isRecon },
    { label: 'Notes', before: original.notes, after: updated.notes },
  ];
  return fields.filter((f) => f.before !== f.after);
}

export const IncomeConfirmModal: React.FC<IncomeConfirmModalProps> = ({
  action,
  spreadsheetTitle,
  ledgerTabName,
  isSubmitting,
  onCancel,
  onConfirm,
}) => {
  if (!action) return null;

  const title =
    action.kind === 'bulk-append'
      ? 'Confirm Bulk Sync to Income_Ledger'
      : action.kind === 'manual-create'
        ? 'Confirm Manual Income Entry'
        : 'Confirm Income Record Update';

  const confirmLabel =
    action.kind === 'bulk-append'
      ? `Append ${action.records.length} Row${action.records.length === 1 ? '' : 's'}`
      : action.kind === 'manual-create'
        ? 'Add to Income_Ledger'
        : 'Save Changes';

  const diffs =
    action.kind === 'edit-update' ? computeDiffs(action.original, action.updated) : [];

  const totalBulkAmount =
    action.kind === 'bulk-append'
      ? action.records.reduce((sum, r) => sum + r.amount, 0)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="income-confirm-title"
    >
      <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-teal-700" aria-hidden="true" />
            <h2 id="income-confirm-title" className="text-base font-semibold text-slate-900">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
            aria-label="Cancel confirmation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-6 text-xs text-slate-700">
          <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Target Google Sheet</span>
              <span className="font-medium text-slate-900">{spreadsheetTitle}</span>
            </div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-slate-500">Worksheet Tab</span>
              <span className="font-mono font-semibold text-teal-800">{ledgerTabName}</span>
            </div>
          </div>

          {action.kind === 'bulk-append' && (
            <>
              <div className="grid grid-cols-3 gap-3 rounded-md border border-slate-200 p-3 text-center">
                <div>
                  <div className="text-[11px] text-slate-500">Rows to Append</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-emerald-700 tabular-nums">
                    {action.records.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Total Amount</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-emerald-700 tabular-nums">
                    {formatUsd(totalBulkAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Duplicates Skipped</div>
                  <div className="mt-0.5 font-mono text-base font-semibold text-slate-700 tabular-nums">
                    {action.summary.alreadyInSheet + action.summary.duplicateInCsv}
                  </div>
                </div>
              </div>

              <div className="max-h-48 overflow-auto rounded-md border border-slate-200">
                <table className="w-full text-left text-[11px]">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-2.5 py-1.5 font-medium">Inc_ID</th>
                      <th className="px-2.5 py-1.5 font-medium">Date</th>
                      <th className="px-2.5 py-1.5 font-medium">Category</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {action.records.slice(0, 8).map((rec) => (
                      <tr key={rec.incId}>
                        <td className="px-2.5 py-1.5 font-mono text-slate-600">{rec.incId}</td>
                        <td className="px-2.5 py-1.5 font-mono tabular-nums">{rec.date}</td>
                        <td className="max-w-[160px] truncate px-2.5 py-1.5">{rec.category}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-medium text-emerald-700 tabular-nums">
                          {formatUsd(rec.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {action.records.length > 8 && (
                  <div className="border-t border-slate-100 bg-slate-50 px-3 py-1.5 text-center text-[11px] text-slate-500">
                    + {action.records.length - 8} more row(s)
                  </div>
                )}
              </div>
            </>
          )}

          {action.kind === 'manual-create' && (
            <div className="space-y-1.5 rounded-md border border-slate-200 p-4">
              <div className="flex justify-between">
                <span className="text-slate-500">Generated Inc_ID</span>
                <span className="font-mono font-semibold text-slate-900">{action.record.incId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Date &amp; Amount</span>
                <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                  {action.record.date} · {formatUsd(action.record.amount)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Category / Sub Category</span>
                <span className="font-medium text-slate-900">
                  {action.record.category}
                  {action.record.subCategory ? ` → ${action.record.subCategory}` : ''}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Status</span>
                <span className="font-medium text-slate-900">{action.record.status}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 shrink-0">Description</span>
                <span className="truncate text-right text-slate-900">{action.record.description}</span>
              </div>
              {action.record.notes && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500 shrink-0">Notes</span>
                  <span className="truncate text-right text-slate-700">{action.record.notes}</span>
                </div>
              )}
            </div>
          )}

          {action.kind === 'edit-update' && (
            <div className="space-y-2">
              <div className="text-slate-600">
                Updating Sheet Row{' '}
                <strong className="font-mono text-slate-900">
                  #{action.updated.sheetRowNumber}
                </strong>{' '}
                (<span className="font-mono">{action.updated.incId}</span>):
              </div>
              {diffs.length === 0 ? (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-slate-500">
                  No field values changed.
                </div>
              ) : (
                <div className="max-h-52 overflow-auto rounded-md border border-slate-200">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Field</th>
                        <th className="px-2.5 py-1.5 font-medium">Before</th>
                        <th className="px-2.5 py-1.5 font-medium">After</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {diffs.map((d) => (
                        <tr key={d.label}>
                          <td className="px-2.5 py-1.5 font-medium text-slate-800">{d.label}</td>
                          <td className="px-2.5 py-1.5 text-slate-500 line-through">
                            {d.before || '—'}
                          </td>
                          <td className="px-2.5 py-1.5 font-medium text-teal-800">
                            {d.after || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isSubmitting}
              className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {isSubmitting ? 'Writing to Google Sheets...' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
