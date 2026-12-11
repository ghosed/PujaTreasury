import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CategoryBreakdownItem,
  DynamicChartSpec,
  IncomeCategoryBreakdownItem,
  MonthlyTrendItem,
  SourceBreakdownItem,
} from '../../types/chatbot';
import { formatUsd } from '../../utils/chatbotAnalytics';

const CHART_PALETTE = [
  '#0f766e',
  '#334155',
  '#0284c7',
  '#d97706',
  '#475569',
  '#059669',
  '#6366f1',
  '#dc2626',
];

function formatMetricValue(val: unknown, mode: 'currency' | 'count'): string {
  const num = Number(val);
  if (!Number.isFinite(num)) return String(val ?? '');
  return mode === 'currency' ? formatUsd(num) : num.toLocaleString('en-US');
}

export const DynamicChartRenderer: React.FC<{ spec: DynamicChartSpec }> = ({ spec }) => {
  const { chartType, title, subtitle, xKey, valueKey, secondaryValueKey, valueFormat, data } =
    spec;

  if (!data || data.length === 0) return null;

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
      <div className="mb-2.5">
        <h4 className="text-xs font-semibold text-slate-900">{title}</h4>
        {subtitle && <p className="mt-0.5 text-[11px] text-slate-500">{subtitle}</p>}
      </div>

      <div className="h-[230px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          {chartType === 'pie' ? (
            <PieChart>
              <Pie
                data={data}
                dataKey={valueKey}
                nameKey={xKey}
                cx="50%"
                cy="50%"
                innerRadius={48}
                outerRadius={82}
                paddingAngle={2}
              >
                {data.map((_, idx) => (
                  <Cell key={idx} fill={CHART_PALETTE[idx % CHART_PALETTE.length]} />
                ))}
              </Pie>
              <Tooltip
                formatter={(val) => formatMetricValue(val, valueFormat)}
                contentStyle={{
                  fontSize: '12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontFamily: 'JetBrains Mono, monospace',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
            </PieChart>
          ) : chartType === 'line' ? (
            <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey={xKey} tick={{ fontSize: 11, fill: '#475569' }} />
              <YAxis
                tick={{ fontSize: 11, fill: '#475569' }}
                tickFormatter={(v) =>
                  valueFormat === 'currency' ? `$${Number(v).toLocaleString()}` : String(v)
                }
              />
              <Tooltip
                formatter={(val) => formatMetricValue(val, valueFormat)}
                contentStyle={{
                  fontSize: '12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontFamily: 'JetBrains Mono, monospace',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
              <Line
                type="monotone"
                dataKey={valueKey}
                stroke="#0f766e"
                strokeWidth={2}
                dot={{ r: 3 }}
              />
              {secondaryValueKey && (
                <Line
                  type="monotone"
                  dataKey={secondaryValueKey}
                  stroke="#334155"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              )}
            </LineChart>
          ) : (
            <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
              <XAxis
                dataKey={xKey}
                tick={{ fontSize: 11, fill: '#475569' }}
                interval={0}
                angle={data.length > 5 ? -20 : 0}
                textAnchor={data.length > 5 ? 'end' : 'middle'}
                height={data.length > 5 ? 48 : 28}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#475569' }}
                tickFormatter={(v) =>
                  valueFormat === 'currency' ? `$${Number(v).toLocaleString()}` : String(v)
                }
              />
              <Tooltip
                formatter={(val) => formatMetricValue(val, valueFormat)}
                contentStyle={{
                  fontSize: '12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontFamily: 'JetBrains Mono, monospace',
                }}
              />
              {secondaryValueKey && <Legend wrapperStyle={{ fontSize: '11px' }} />}
              <Bar dataKey={valueKey} fill="#0f766e" radius={[4, 4, 0, 0]} />
              {secondaryValueKey && (
                <Bar dataKey={secondaryValueKey} fill="#d97706" radius={[4, 4, 0, 0]} />
              )}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
};

const ComparativeCategoryTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload?: CategoryBreakdownItem }>;
}> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  if (!item) return null;

  const variancePrefix = item.varianceUsd > 0 ? '+' : '';

  return (
    <div className="rounded-md border border-slate-300 bg-white px-3 py-2.5 text-xs shadow-sm">
      <div className="font-semibold text-slate-900">{item.category}</div>
      <div className="mt-1.5 space-y-1 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-5">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#2563eb]" />
            Budget
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.budgetUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="font-sans text-slate-600">Over \ Under</span>
          <span
            className={`font-medium ${
              item.overUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {formatUsd(item.overUnderUsd)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-5 border-t border-slate-100 pt-1">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#dc2626]" />
            Expense Ledger ({item.count})
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.totalUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#334155]" />
            Bank Ledger ({item.bankCount})
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.bankTotalUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5 border-t border-slate-100 pt-1">
          <span className="font-sans text-slate-500">Diff (Exp − Bank)</span>
          <span
            className={`font-medium ${
              item.varianceCents === 0
                ? 'text-slate-600'
                : item.varianceCents > 0
                  ? 'text-teal-700'
                  : 'text-amber-700'
            }`}
          >
            {variancePrefix}
            {formatUsd(item.varianceUsd)}
          </span>
        </div>
      </div>
    </div>
  );
};

export const CategoryBreakdownChart: React.FC<{
  items: CategoryBreakdownItem[];
  chartMode: 'bar' | 'table';
  selectedCategory: string | null;
  onSelectCategory: (category: string) => void;
  expenseLedgerTotalUsd: number;
  bankLedgerTotalUsd: number;
  expenseCount: number;
  bankExpenseCount: number;
}> = ({
  items,
  chartMode,
  selectedCategory,
  onSelectCategory,
  expenseLedgerTotalUsd,
  bankLedgerTotalUsd,
  expenseCount,
  bankExpenseCount,
}) => {
  if (items.length === 0) {
    return (
      <div className="flex h-[250px] items-center justify-center text-xs text-slate-500">
        No expense categories match the active filters.
      </div>
    );
  }

  const chartHeight = Math.max(280, items.length * 48 + 56);
  const tableBudgetCents = items.reduce((sum, item) => sum + item.budgetCents, 0);
  const tableBudgetUsd = Math.round(tableBudgetCents) / 100;
  const tableExpenseCents = items.reduce((sum, item) => sum + item.totalCents, 0);
  const tableOverUnderCents = tableBudgetCents - tableExpenseCents;
  const tableOverUnderUsd = Math.round(tableOverUnderCents) / 100;
  const tableBankCents = items.reduce((sum, item) => sum + item.bankTotalCents, 0);
  const tableBankUsd = Math.round(tableBankCents) / 100;
  const tableBankCount = items.reduce((sum, item) => sum + item.bankCount, 0);
  const excludedBlankBankCount = Math.max(0, bankExpenseCount - tableBankCount);
  const excludedBlankBankUsd = Math.max(0, Math.round((bankLedgerTotalUsd - tableBankUsd) * 100) / 100);
  const totalDiffUsd = expenseLedgerTotalUsd - tableBankUsd;
  const totalDiffPrefix = totalDiffUsd > 0 ? '+' : '';

  return (
    <div className="space-y-3">
      {chartMode === 'table' ? (
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200">
                <th className="px-3 py-2 font-medium whitespace-nowrap">Category</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Budget</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Over \ Under
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Expense Ledger
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Bank Ledger
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Diff (Exp − Bank)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const isSelected =
                  selectedCategory?.toLowerCase() === item.category.toLowerCase();
                const diffPrefix = item.varianceUsd > 0 ? '+' : '';
                return (
                  <tr
                    key={item.category}
                    onClick={() => onSelectCategory(item.category)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">
                      {item.category}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {formatUsd(item.budgetUsd)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono font-medium tabular-nums whitespace-nowrap ${
                        item.overUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {formatUsd(item.overUnderUsd)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      <span>{formatUsd(item.totalUsd)}</span>
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        ({item.count})
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      <span>{formatUsd(item.bankTotalUsd)}</span>
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        ({item.bankCount})
                      </span>
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                        item.varianceCents === 0
                          ? 'text-slate-500'
                          : item.varianceCents > 0
                            ? 'text-teal-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {diffPrefix}
                      {formatUsd(item.varianceUsd)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
              <tr>
                <td className="px-3 py-2 whitespace-nowrap">
                  Total ({items.length} categories)
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {formatUsd(tableBudgetUsd)}
                </td>
                <td
                  className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                    tableOverUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                  }`}
                >
                  {formatUsd(tableOverUnderUsd)}
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-teal-800 whitespace-nowrap">
                  {formatUsd(expenseLedgerTotalUsd)}
                  <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                    ({expenseCount})
                  </span>
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {formatUsd(tableBankUsd)}
                  <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                    ({tableBankCount})
                  </span>
                </td>
                <td
                  className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                    Math.abs(totalDiffUsd) < 0.005
                      ? 'text-slate-600'
                      : totalDiffUsd > 0
                        ? 'text-teal-700'
                        : 'text-amber-700'
                  }`}
                >
                  {totalDiffPrefix}
                  {formatUsd(totalDiffUsd)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div style={{ height: `${chartHeight}px` }} className="w-full">
          <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={items}
                layout="vertical"
                margin={{ top: 6, right: 20, left: 8, bottom: 8 }}
                barGap={3}
                barCategoryGap="22%"
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fontSize: 11, fill: '#475569' }}
                  tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
                />
                <YAxis
                  type="category"
                  dataKey="category"
                  interval={0}
                  width={142}
                  tick={{ fontSize: 11, fill: '#0f172a' }}
                  tickFormatter={(val: string) =>
                    val.length > 21 ? `${val.slice(0, 20)}…` : val
                  }
                />
                <Tooltip content={<ComparativeCategoryTooltip />} cursor={{ fill: '#f8fafc' }} />
                <Legend verticalAlign="top" wrapperStyle={{ fontSize: '11px', paddingBottom: '12px' }} />
                <Bar
                  dataKey="budgetUsd"
                  name="Budget"
                  fill="#2563eb"
                  radius={[0, 3, 3, 0]}
                  className="cursor-pointer"
                  onClick={(_entry, index) => {
                    const item = items[index];
                    if (item?.category) onSelectCategory(item.category);
                  }}
                >
                  {items.map((item) => {
                    const isDimmed =
                      Boolean(selectedCategory) &&
                      selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                    return (
                      <Cell
                        key={`budget-${item.category}`}
                        fill="#2563eb"
                        fillOpacity={isDimmed ? 0.35 : 1}
                      />
                    );
                  })}
                </Bar>
                <Bar
                  dataKey="totalUsd"
                  name="Expense Ledger"
                  fill="#dc2626"
                  radius={[0, 3, 3, 0]}
                  className="cursor-pointer"
                  onClick={(_entry, index) => {
                    const item = items[index];
                    if (item?.category) onSelectCategory(item.category);
                  }}
                >
                  {items.map((item) => {
                    const isDimmed =
                      Boolean(selectedCategory) &&
                      selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                    return (
                      <Cell
                        key={`exp-${item.category}`}
                        fill="#dc2626"
                        fillOpacity={isDimmed ? 0.35 : 1}
                      />
                    );
                  })}
                </Bar>
                <Bar
                  dataKey="bankTotalUsd"
                  name="Bank Ledger"
                  fill="#334155"
                  radius={[0, 3, 3, 0]}
                  className="cursor-pointer"
                  onClick={(_entry, index) => {
                    const item = items[index];
                    if (item?.category) onSelectCategory(item.category);
                  }}
                >
                  {items.map((item) => {
                    const isDimmed =
                      Boolean(selectedCategory) &&
                      selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                    return (
                      <Cell
                        key={`bank-${item.category}`}
                        fill="#334155"
                        fillOpacity={isDimmed ? 0.35 : 1}
                      />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
        </div>
      )}

      {/* Totals Verification Footer */}
      <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {tableBudgetCents > 0 && (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#2563eb]" />
                  <span className="text-slate-600">Budget Total:</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900">
                    {formatUsd(tableBudgetUsd)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-600">Over \ Under:</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      tableOverUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {formatUsd(tableOverUnderUsd)}
                  </span>
                </div>
              </>
            )}
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#dc2626]" />
              <span className="text-slate-600">Expense Ledger Total:</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatUsd(expenseLedgerTotalUsd)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                ({expenseCount})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#334155]" />
              <span className="text-slate-600">
                {excludedBlankBankCount > 0 ? 'Categorized Bank Total:' : 'Bank Ledger Total:'}
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatUsd(tableBankUsd)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                ({tableBankCount})
              </span>
            </div>
          </div>
          <div className="font-mono text-[11px] tabular-nums text-slate-600">
            Diff (Exp − Bank):{' '}
            <span
              className={`font-semibold ${
                Math.abs(totalDiffUsd) < 0.005
                  ? 'text-slate-700'
                  : totalDiffUsd > 0
                    ? 'text-teal-700'
                    : 'text-amber-700'
              }`}
            >
              {totalDiffPrefix}
              {formatUsd(totalDiffUsd)}
            </span>
          </div>
        </div>
        {excludedBlankBankCount > 0 && (
          <div className="border-t border-slate-200/80 pt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            Excludes {excludedBlankBankCount} blank-category Bank row
            {excludedBlankBankCount === 1 ? '' : 's'} ({formatUsd(excludedBlankBankUsd)}) · Full Bank Ledger Total: {formatUsd(bankLedgerTotalUsd)} ({bankExpenseCount})
          </div>
        )}
      </div>
    </div>
  );
};

const ComparativeIncomeCategoryTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload?: IncomeCategoryBreakdownItem }>;
}> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  if (!item) return null;

  const variancePrefix = item.varianceUsd > 0 ? '+' : '';
  const overUnderPrefix = item.overUnderCents > 0 ? '+' : '';

  return (
    <div className="rounded-md border border-slate-300 bg-white px-3 py-2.5 text-xs shadow-sm">
      <div className="font-semibold text-slate-900">{item.category}</div>
      <div className="mt-1.5 space-y-1 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-5">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#2563eb]" />
            Budget
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.budgetUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="font-sans text-slate-600">Over \ Under</span>
          <span
            className={`font-medium ${
              item.overUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {overUnderPrefix}
            {formatUsd(item.overUnderUsd)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-5 border-t border-slate-100 pt-1">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#059669]" />
            Income Ledger ({item.count})
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.totalUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="flex items-center gap-1.5 font-sans text-slate-600">
            <span className="inline-block h-2 w-2 rounded-xs bg-[#334155]" />
            Bank Ledger ({item.bankCount})
          </span>
          <span className="font-medium text-slate-900">{formatUsd(item.bankTotalUsd)}</span>
        </div>
        <div className="flex items-center justify-between gap-5 border-t border-slate-100 pt-1">
          <span className="font-sans text-slate-500">Diff (Inc − Bank)</span>
          <span
            className={`font-medium ${
              item.varianceCents === 0
                ? 'text-slate-600'
                : item.varianceCents > 0
                  ? 'text-emerald-700'
                  : 'text-amber-700'
            }`}
          >
            {variancePrefix}
            {formatUsd(item.varianceUsd)}
          </span>
        </div>
      </div>
    </div>
  );
};

export const IncomeCategoryBreakdownChart: React.FC<{
  items: IncomeCategoryBreakdownItem[];
  chartMode: 'bar' | 'table';
  selectedCategory: string | null;
  onSelectCategory: (category: string) => void;
  incomeLedgerTotalUsd: number;
  bankLedgerTotalUsd: number;
  incomeCount: number;
  bankIncomeCount: number;
}> = ({
  items,
  chartMode,
  selectedCategory,
  onSelectCategory,
  incomeLedgerTotalUsd,
  bankLedgerTotalUsd,
  incomeCount,
  bankIncomeCount,
}) => {
  if (items.length === 0) {
    return (
      <div className="flex h-[250px] items-center justify-center text-xs text-slate-500">
        No income categories match the active filters.
      </div>
    );
  }

  const chartHeight = Math.max(280, items.length * 48 + 56);
  const tableBudgetCents = items.reduce((sum, item) => sum + item.budgetCents, 0);
  const tableBudgetUsd = Math.round(tableBudgetCents) / 100;
  const tableIncomeCents = items.reduce((sum, item) => sum + item.totalCents, 0);
  const tableOverUnderCents = tableIncomeCents - tableBudgetCents;
  const tableOverUnderUsd = Math.round(tableOverUnderCents) / 100;
  const tableOverUnderPrefix = tableOverUnderCents > 0 ? '+' : '';
  const tableBankCents = items.reduce((sum, item) => sum + item.bankTotalCents, 0);
  const tableBankUsd = Math.round(tableBankCents) / 100;
  const tableBankCount = items.reduce((sum, item) => sum + item.bankCount, 0);
  const excludedBlankBankCount = Math.max(0, bankIncomeCount - tableBankCount);
  const excludedBlankBankUsd = Math.max(
    0,
    Math.round((bankLedgerTotalUsd - tableBankUsd) * 100) / 100
  );
  const totalDiffUsd = incomeLedgerTotalUsd - tableBankUsd;
  const totalDiffPrefix = totalDiffUsd > 0 ? '+' : '';

  return (
    <div className="space-y-3">
      {chartMode === 'table' ? (
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200">
                <th className="px-3 py-2 font-medium whitespace-nowrap">Category</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Budget</th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Over \ Under
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Income Ledger
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Bank Ledger
                </th>
                <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  Diff (Inc − Bank)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const isSelected =
                  selectedCategory?.toLowerCase() === item.category.toLowerCase();
                const diffPrefix = item.varianceUsd > 0 ? '+' : '';
                const overUnderPrefix = item.overUnderCents > 0 ? '+' : '';
                return (
                  <tr
                    key={item.category}
                    onClick={() => onSelectCategory(item.category)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">
                      {item.category}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {formatUsd(item.budgetUsd)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono font-medium tabular-nums whitespace-nowrap ${
                        item.overUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {overUnderPrefix}
                      {formatUsd(item.overUnderUsd)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                      <span>{formatUsd(item.totalUsd)}</span>
                      <span className="ml-1.5 text-[11px] text-slate-400">({item.count})</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      <span>{formatUsd(item.bankTotalUsd)}</span>
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        ({item.bankCount})
                      </span>
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                        item.varianceCents === 0
                          ? 'text-slate-500'
                          : item.varianceCents > 0
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {diffPrefix}
                      {formatUsd(item.varianceUsd)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
              <tr>
                <td className="px-3 py-2 whitespace-nowrap">
                  Total ({items.length} categories)
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {formatUsd(tableBudgetUsd)}
                </td>
                <td
                  className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                    tableOverUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                  }`}
                >
                  {tableOverUnderPrefix}
                  {formatUsd(tableOverUnderUsd)}
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                  {formatUsd(incomeLedgerTotalUsd)}
                  <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                    ({incomeCount})
                  </span>
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {formatUsd(tableBankUsd)}
                  <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                    ({tableBankCount})
                  </span>
                </td>
                <td
                  className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                    Math.abs(totalDiffUsd) < 0.005
                      ? 'text-slate-600'
                      : totalDiffUsd > 0
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                  }`}
                >
                  {totalDiffPrefix}
                  {formatUsd(totalDiffUsd)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div style={{ height: `${chartHeight}px` }} className="w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={items}
              layout="vertical"
              margin={{ top: 6, right: 20, left: 8, bottom: 8 }}
              barGap={3}
              barCategoryGap="22%"
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
              <XAxis
                type="number"
                tick={{ fontSize: 11, fill: '#475569' }}
                tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
              />
              <YAxis
                type="category"
                dataKey="category"
                interval={0}
                width={142}
                tick={{ fontSize: 11, fill: '#0f172a' }}
                tickFormatter={(val: string) =>
                  val.length > 21 ? `${val.slice(0, 20)}…` : val
                }
              />
              <Tooltip
                content={<ComparativeIncomeCategoryTooltip />}
                cursor={{ fill: '#f8fafc' }}
              />
              <Legend
                verticalAlign="top"
                wrapperStyle={{ fontSize: '11px', paddingBottom: '12px' }}
              />
              <Bar
                dataKey="budgetUsd"
                name="Budget"
                fill="#2563eb"
                radius={[0, 3, 3, 0]}
                className="cursor-pointer"
                onClick={(_entry, index) => {
                  const item = items[index];
                  if (item?.category) onSelectCategory(item.category);
                }}
              >
                {items.map((item) => {
                  const isDimmed =
                    Boolean(selectedCategory) &&
                    selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                  return (
                    <Cell
                      key={`inc-budget-${item.category}`}
                      fill="#2563eb"
                      fillOpacity={isDimmed ? 0.35 : 1}
                    />
                  );
                })}
              </Bar>
              <Bar
                dataKey="totalUsd"
                name="Income Ledger"
                fill="#059669"
                radius={[0, 3, 3, 0]}
                className="cursor-pointer"
                onClick={(_entry, index) => {
                  const item = items[index];
                  if (item?.category) onSelectCategory(item.category);
                }}
              >
                {items.map((item) => {
                  const isDimmed =
                    Boolean(selectedCategory) &&
                    selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                  return (
                    <Cell
                      key={`inc-${item.category}`}
                      fill="#059669"
                      fillOpacity={isDimmed ? 0.35 : 1}
                    />
                  );
                })}
              </Bar>
              <Bar
                dataKey="bankTotalUsd"
                name="Bank Ledger"
                fill="#334155"
                radius={[0, 3, 3, 0]}
                className="cursor-pointer"
                onClick={(_entry, index) => {
                  const item = items[index];
                  if (item?.category) onSelectCategory(item.category);
                }}
              >
                {items.map((item) => {
                  const isDimmed =
                    Boolean(selectedCategory) &&
                    selectedCategory?.toLowerCase() !== item.category.toLowerCase();
                  return (
                    <Cell
                      key={`bank-inc-${item.category}`}
                      fill="#334155"
                      fillOpacity={isDimmed ? 0.35 : 1}
                    />
                  );
                })}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Totals Verification Footer */}
      <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {tableBudgetCents > 0 && (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#2563eb]" />
                  <span className="text-slate-600">Budget Total:</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900">
                    {formatUsd(tableBudgetUsd)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-600">Over \ Under:</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      tableOverUnderCents < 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {tableOverUnderPrefix}
                    {formatUsd(tableOverUnderUsd)}
                  </span>
                </div>
              </>
            )}
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#059669]" />
              <span className="text-slate-600">Income Ledger Total:</span>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatUsd(incomeLedgerTotalUsd)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                ({incomeCount})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#334155]" />
              <span className="text-slate-600">
                {excludedBlankBankCount > 0 ? 'Categorized Bank Total:' : 'Bank Ledger Total:'}
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {formatUsd(tableBankUsd)}
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                ({tableBankCount})
              </span>
            </div>
          </div>
          <div className="font-mono text-[11px] tabular-nums text-slate-600">
            Diff (Inc − Bank):{' '}
            <span
              className={`font-semibold ${
                Math.abs(totalDiffUsd) < 0.005
                  ? 'text-slate-700'
                  : totalDiffUsd > 0
                    ? 'text-emerald-700'
                    : 'text-amber-700'
              }`}
            >
              {totalDiffPrefix}
              {formatUsd(totalDiffUsd)}
            </span>
          </div>
        </div>
        {excludedBlankBankCount > 0 && (
          <div className="border-t border-slate-200/80 pt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            Excludes {excludedBlankBankCount} blank-category Bank Income row
            {excludedBlankBankCount === 1 ? '' : 's'} ({formatUsd(excludedBlankBankUsd)}) · Full
            Bank Income Total: {formatUsd(bankLedgerTotalUsd)} ({bankIncomeCount})
          </div>
        )}
      </div>
    </div>
  );
};

export const LedgerComparisonChart: React.FC<{
  ledgerSplit: Array<{
    ledger: string;
    expenseLedgerUsd: number;
    bankExpenseUsd: number;
    paidUsd: number;
    pendingUsd: number;
  }>;
}> = ({ ledgerSplit }) => {
  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={ledgerSplit} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
          <XAxis dataKey="ledger" tick={{ fontSize: 12, fill: '#0f172a' }} />
          <YAxis
            tick={{ fontSize: 11, fill: '#475569' }}
            tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
          />
          <Tooltip
            formatter={(val) => formatUsd(Number(val))}
            contentStyle={{
              fontSize: '12px',
              borderRadius: '6px',
              border: '1px solid #cbd5e1',
              fontFamily: 'JetBrains Mono, monospace',
            }}
          />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Bar dataKey="paidUsd" name="Expense Paid" fill="#0f766e" radius={[4, 4, 0, 0]} />
          <Bar dataKey="pendingUsd" name="Expense Pending" fill="#d97706" radius={[4, 4, 0, 0]} />
          <Bar dataKey="bankExpenseUsd" name="Bank Debits" fill="#334155" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};

export const MonthlyTrendChart: React.FC<{ items: MonthlyTrendItem[] }> = ({ items }) => {
  if (items.length === 0) {
    return (
      <div className="flex h-[220px] items-center justify-center text-xs text-slate-500">
        No dated transactions available for trend charting.
      </div>
    );
  }

  return (
    <div className="h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={items} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#475569' }} />
          <YAxis
            tick={{ fontSize: 11, fill: '#475569' }}
            tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
          />
          <Tooltip
            formatter={(val) => formatUsd(Number(val))}
            contentStyle={{
              fontSize: '12px',
              borderRadius: '6px',
              border: '1px solid #cbd5e1',
              fontFamily: 'JetBrains Mono, monospace',
            }}
          />
          <Legend wrapperStyle={{ fontSize: '11px' }} />
          <Line
            type="monotone"
            dataKey="expenseLedgerUsd"
            name="Expense Ledger"
            stroke="#0f766e"
            strokeWidth={2}
            dot={{ r: 3 }}
          />
          <Line
            type="monotone"
            dataKey="bankExpenseUsd"
            name="Bank Expenses"
            stroke="#334155"
            strokeWidth={2}
            dot={{ r: 3 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export const SourceUnlinkedChart: React.FC<{
  items: SourceBreakdownItem[];
  onSelectSource: (source: string) => void;
}> = ({ items, onSelectSource }) => {
  const top = items.slice(0, 8);
  if (top.length === 0) {
    return (
      <div className="flex h-[200px] items-center justify-center text-xs text-slate-500">
        All Bank expenses are linked to Expense Ledger.
      </div>
    );
  }

  return (
    <div className="h-[210px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={top} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: 11, fill: '#475569' }}
            tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
          />
          <YAxis
            type="category"
            dataKey="source"
            width={110}
            tick={{ fontSize: 11, fill: '#0f172a' }}
          />
          <Tooltip
            formatter={(val) => [formatUsd(Number(val)), 'Unlinked Bank Spend']}
            contentStyle={{
              fontSize: '12px',
              borderRadius: '6px',
              border: '1px solid #cbd5e1',
              fontFamily: 'JetBrains Mono, monospace',
            }}
          />
          <Bar
            dataKey="unlinkedUsd"
            fill="#d97706"
            radius={[0, 4, 4, 0]}
            className="cursor-pointer"
            onClick={(_entry, index) => {
              const item = top[index];
              if (item?.source) onSelectSource(item.source);
            }}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
};
