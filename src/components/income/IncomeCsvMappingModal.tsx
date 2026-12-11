import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { IncomeCsvColumnMapping, UploadedIncomeCsv } from '../../types/income';

interface IncomeCsvMappingModalProps {
  file: UploadedIncomeCsv | null;
  onClose: () => void;
  onSave: (fileId: string, mapping: IncomeCsvColumnMapping) => void;
}

const FIELD_CONFIG: Array<{
  key: keyof IncomeCsvColumnMapping;
  label: string;
  required: boolean;
  hint: string;
}> = [
  { key: 'incIdCol', label: 'Unique ID (Inc_ID)', required: false, hint: 'Optional — auto-generated if blank' },
  { key: 'dateCol', label: 'Date', required: true, hint: 'Income / receipt date' },
  { key: 'amountCol', label: 'Amount', required: true, hint: 'Income amount in USD' },
  { key: 'categoryCol', label: 'Category', required: true, hint: 'Primary income category' },
  { key: 'descriptionCol', label: 'Description', required: true, hint: 'Item / donor / receipt details' },
  { key: 'statusCol', label: 'Status', required: false, hint: 'Defaults to first LookUp status if unmapped' },
  { key: 'subCategoryCol', label: 'Sub Category', required: false, hint: 'Optional' },
  { key: 'pujaCol', label: 'Puja', required: false, hint: 'Optional' },
  { key: 'paymentModeCol', label: 'Payment Mode', required: false, hint: 'Optional' },
  { key: 'reconSourceCol', label: 'Recon Source', required: false, hint: 'Optional' },
  { key: 'reconSourceIdCol', label: 'Recon Source_ID', required: false, hint: 'Optional' },
  { key: 'notesCol', label: 'Notes', required: false, hint: 'Optional (Notes / Donor / Remarks)' },
];

export const IncomeCsvMappingModal: React.FC<IncomeCsvMappingModalProps> = ({
  file,
  onClose,
  onSave,
}) => {
  const [mapping, setMapping] = useState<IncomeCsvColumnMapping>({
    incIdCol: null,
    dateCol: null,
    amountCol: null,
    categoryCol: null,
    subCategoryCol: null,
    descriptionCol: null,
    statusCol: null,
    pujaCol: null,
    paymentModeCol: null,
    reconSourceCol: null,
    reconSourceIdCol: null,
    notesCol: null,
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (file) {
      setMapping(file.mapping);
      setError(null);
    }
  }, [file]);

  if (!file) return null;

  const sampleRows = file.rows.slice(0, 3);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!mapping.dateCol || !mapping.amountCol || !mapping.categoryCol || !mapping.descriptionCol) {
      setError('Date, Amount, Category, and Description columns are required.');
      return;
    }
    onSave(file.id, mapping);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="income-csv-mapping-title"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="income-csv-mapping-title" className="text-base font-semibold text-slate-900">
              Map Income CSV Columns
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              File: <span className="font-mono text-slate-700">{file.fileName}</span> ({file.rows.length} rows)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="Close mapping modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-5 p-6">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {FIELD_CONFIG.map((cfg) => (
              <div key={cfg.key}>
                <label
                  htmlFor={`inc-map-${cfg.key}`}
                  className="block text-xs font-medium text-slate-700"
                >
                  {cfg.label} {cfg.required && <span className="text-red-600">*</span>}
                </label>
                <select
                  id={`inc-map-${cfg.key}`}
                  value={mapping[cfg.key] ?? ''}
                  onChange={(e) =>
                    setMapping((prev) => ({
                      ...prev,
                      [cfg.key]: e.target.value || null,
                    }))
                  }
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="">— Not Mapped —</option>
                  {file.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
                <p className="mt-0.5 text-[11px] text-slate-400">{cfg.hint}</p>
              </div>
            ))}
          </div>

          {sampleRows.length > 0 && (
            <div className="overflow-hidden rounded-md border border-slate-200">
              <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-medium text-slate-600">
                CSV Preview (first {sampleRows.length} rows)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      {file.headers.slice(0, 7).map((h) => (
                        <th key={h} className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sampleRows.map((row, idx) => (
                      <tr key={idx}>
                        {file.headers.slice(0, 7).map((h) => (
                          <td key={h} className="max-w-[160px] truncate px-2.5 py-1.5 text-slate-700">
                            {row[h]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800"
            >
              Apply Column Mapping
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
