import {
  type Content,
  type FunctionDeclaration,
  type Part,
  Type,
} from '@google/genai';
import type {
  ChatApiRequest,
  ChatApiResponse,
  ChatTurnHistoryItem,
  ChatTableData,
  DynamicChartSpec,
  SqlQueryAudit,
} from '../src/types/chatbot.ts';
import {
  FALLBACK_CHAT_MODEL,
  formatGeminiError,
  generateContentWithRetryAndFallback,
  getGeminiClient,
  getThinkingLevelForModel,
  PRIMARY_CHAT_MODEL,
} from './geminiClient.ts';
import { runReadOnlySqlOnSnapshot, SQL_SCHEMA_DESCRIPTION } from './sqlEngine.ts';

const MAX_HISTORY_MESSAGES = 6;
const MAX_HISTORY_CHARS = 1200;
const MAX_ROWS_FOR_MODEL = 35;
const MAX_CELL_CHARS_FOR_MODEL = 160;
const MAX_TOOL_TURNS = 4;

const runSqlQueryTool: FunctionDeclaration = {
  name: 'run_sql_query',
  description:
    'Execute a read-only SQLite SELECT or WITH query over expense_ledger, income_ledger, bank_ledger, cat_subcat, income_cat_subcat, category_budgets, and income_category_budgets. Always aggregate monetary columns using amount_cents or abs_amount_cents (exact integer cents) and convert via ROUND(SUM(...) / 100.0, 2).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      sql: {
        type: Type.STRING,
        description:
          'Single valid SQLite SELECT or WITH statement. Never use INSERT/UPDATE/DELETE/PRAGMA.',
      },
      purpose: {
        type: Type.STRING,
        description: 'Brief 4-10 word description of what this query measures.',
      },
    },
    required: ['sql', 'purpose'],
  },
};

const setVisualOutputTool: FunctionDeclaration = {
  name: 'set_visual_output',
  description:
    'Optional UI tool to attach an interactive chart (bar, pie, or line) and/or 2-3 follow-up prompts grounded in the SQL query outputs. Only call this when a chart is helpful or follow-up prompts are needed; do NOT duplicate large SQL tables here because run_sql_query already attaches the full exportable table automatically.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      chartType: {
        type: Type.STRING,
        description: "One of 'bar', 'pie', 'line', or 'none'.",
      },
      chartTitle: {
        type: Type.STRING,
        description: 'Short descriptive chart title.',
      },
      chartSubtitle: {
        type: Type.STRING,
        description: 'Optional subtitle indicating filter scope or period.',
      },
      xKey: {
        type: Type.STRING,
        description: 'Property name in chartData rows used as label/category/month.',
      },
      valueKey: {
        type: Type.STRING,
        description: 'Primary numeric property name in chartData rows.',
      },
      secondaryValueKey: {
        type: Type.STRING,
        description: 'Optional second numeric property name for grouped bar/line comparison.',
      },
      valueFormat: {
        type: Type.STRING,
        description: "Either 'currency' or 'count'.",
      },
      chartDataJson: {
        type: Type.STRING,
        description:
          'JSON array string of objects matching xKey and valueKey (e.g. [{"category":"Decorations","amount_usd":1250.5}]).',
      },
      tableColumns: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Optional ordered column names if customizing a small summary table.',
      },
      currencyColumns: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Subset of tableColumns containing USD dollar numbers.',
      },
      tableRowsJson: {
        type: Type.STRING,
        description: 'Optional JSON array string of row objects matching tableColumns.',
      },
      followUpPrompts: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '2 to 3 concise follow-up questions the user might ask next.',
      },
    },
  },
};

function buildSystemInstruction(req: ChatApiRequest): string {
  const {
    filters,
    expenses,
    incomes = [],
    bankTransactions,
    categories,
    incomeCategories = [],
    pujas,
  } = req.snapshot;

  return `You are HDBS Puja Financials's financial analytics assistant for the Puja & Regular Expense, Income, and Bank Statement ledgers.
You operate in STRICTLY READ-ONLY mode. You NEVER invent, estimate, or mentally add dollar figures.
Note: Expense rows with sub-category "Seed Money" (and their reconciled Bank Statement entries) are excluded from all tables and calculations because Seed Money is not a true expense (it only exists in the sheet for bank reconciliation).

${SQL_SCHEMA_DESCRIPTION}

Current Loaded Snapshot Stats:
- expense_ledger rows: ${expenses.length}
- income_ledger rows: ${incomes.length}
- bank_ledger rows: ${bankTransactions.length}
- Expense Categories in LookUp: ${categories.slice(0, 30).join(', ') || 'None'}
- Income Categories in LookUp: ${incomeCategories.slice(0, 30).join(', ') || 'None'}
- Distinct Puja tags: ${pujas.join(', ') || 'Puja, Regular'}

Active Dashboard Filters (apply these by default in your SQL WHERE clauses UNLESS the user explicitly asks to compare across all tabs/statuses/links or asks for overall unfiltered totals):
- ledgerScope: ${filters.ledgerScope} (matches expense_ledger.ledger_group, income_ledger.ledger_group, and bank_ledger.account_tab when not 'All')
- pujaTag: ${filters.pujaTag} (matches LOWER(expense_ledger.puja) or LOWER(income_ledger.puja) when not 'all')
- paymentStatus: ${filters.paymentStatus} (matches expense_ledger.normalized_status when not 'All')
- linkState: ${filters.linkState} (matches is_linked = 1 for 'Linked' or is_linked = 0 for 'Unlinked' when not 'All')
- startDate: ${filters.startDate || 'none'}
- endDate: ${filters.endDate || 'none'}

Rules:
1. ALWAYS call \`run_sql_query\` before answering any question about counts, totals, categories, sub-categories, bank sources, reconciliation gaps, income vs expense comparisons, or specific transactions.
2. Batch multiple independent \`run_sql_query\` calls together in the SAME turn whenever you need to compare tables (for example, querying \`expense_ledger\`, \`income_ledger\`, and \`bank_ledger\` in parallel, or using CTEs/UNION in one SQL query) to minimize round-trips.
3. ALWAYS aggregate monetary sums on \`amount_cents\` (or \`abs_amount_cents\` on bank_ledger) and format USD via \`ROUND(SUM(amount_cents) / 100.0, 2)\` in SQL so numbers are penny-exact. Prefer focused \`GROUP BY\` or \`WHERE is_linked = 0\` queries over broad unaggregated table dumps.
4. For Bank Expenses vs Bank Income, always check \`transaction_type = 'Expense'\` vs \`transaction_type = 'Income'\` on \`bank_ledger\`. Use \`income_ledger\` for Income Ledger records and join against \`bank_ledger\` where \`transaction_type = 'Income'\`.
5. If a SQL query returns an error, read the error message, fix your SQL syntax or column name, and call \`run_sql_query\` again.
6. The UI automatically displays and exports the full result table from your last successful \`run_sql_query\`. Only call \`set_visual_output\` when the user requests a chart (\`bar\`, \`pie\`, or \`line\`) or a visual chart clearly improves comprehension—and omit \`tableRowsJson\` when \`run_sql_query\` already returned the needed table.
7. Keep your final text response concise, factual, and formatted in clean Markdown with exact USD amounts ($X,XXX.XX). Never fabricate columns or numbers not observed in tool results.`;
}

export function compactHistoryMessages(
  history: ChatTurnHistoryItem[] | undefined,
  maxMessages = MAX_HISTORY_MESSAGES,
  maxChars = MAX_HISTORY_CHARS
): Array<{ role: 'user' | 'model'; text: string }> {
  if (!Array.isArray(history) || history.length === 0) return [];
  const nonEmpty = history.filter((item) => Boolean(item?.text?.trim()));
  return nonEmpty.slice(-maxMessages).map((item) => {
    const trimmed = item.text.trim();
    const text =
      trimmed.length > maxChars
        ? `${trimmed.slice(0, maxChars)}… [truncated]`
        : trimmed;
    return {
      role: item.role === 'assistant' ? 'model' : 'user',
      text,
    };
  });
}

export function compactRowsForModel(
  rows: Array<Record<string, string | number>>,
  maxRows = MAX_ROWS_FOR_MODEL,
  maxCellChars = MAX_CELL_CHARS_FOR_MODEL
): Array<Record<string, string | number>> {
  return rows.slice(0, maxRows).map((row) => {
    const compacted: Record<string, string | number> = {};
    for (const [key, val] of Object.entries(row)) {
      if (typeof val === 'string' && val.length > maxCellChars) {
        compacted[key] = `${val.slice(0, maxCellChars)}…`;
      } else {
        compacted[key] = val;
      }
    }
    return compacted;
  });
}

function safeParseJsonArray(raw: unknown): Array<Record<string, string | number>> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((item): item is Record<string, string | number> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item))
    );
  } catch {
    return null;
  }
}

function inferCurrencyColumns(columns: string[]): string[] {
  return columns.filter((col) => {
    const lower = col.toLowerCase();
    return (
      (lower.includes('usd') ||
        lower.includes('amount') ||
        lower.includes('total') ||
        lower.includes('paid') ||
        lower.includes('pending') ||
        lower.includes('unlinked') ||
        lower.includes('linked') ||
        lower.includes('balance') ||
        lower.includes('spend') ||
        lower.includes('income') ||
        lower.includes('expense')) &&
      !lower.includes('cents') &&
      !lower.includes('count') &&
      !lower.includes('pct')
    );
  });
}

export async function handleChatRequest(req: ChatApiRequest): Promise<ChatApiResponse> {
  const ai = getGeminiClient();
  const systemInstruction = buildSystemInstruction(req);

  const contents: Content[] = compactHistoryMessages(req.history).map((item) => ({
    role: item.role,
    parts: [{ text: item.text }],
  }));

  contents.push({
    role: 'user',
    parts: [{ text: req.message }],
  });

  const sqlQueries: SqlQueryAudit[] = [];
  let lastSuccessfulTable: ChatTableData | null = null;
  let explicitChartSpec: DynamicChartSpec | null = null;
  let explicitTableData: ChatTableData | null = null;
  let followUpPrompts: string[] = [];

  let activeModel = PRIMARY_CHAT_MODEL;
  let finalAnswer = '';

  const getModelCandidates = (): string[] =>
    activeModel === PRIMARY_CHAT_MODEL
      ? [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL]
      : [activeModel];

  for (let step = 0; step < MAX_TOOL_TURNS; step++) {
    const { response, modelUsed } = await generateContentWithRetryAndFallback({
      generateFn: (params) => ai.models.generateContent(params),
      models: getModelCandidates(),
      buildRequest: (model) => ({
        model,
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
          tools: [{ functionDeclarations: [runSqlQueryTool, setVisualOutputTool] }],
        },
      }),
    });
    activeModel = modelUsed;

    const candidateContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;

    if (!functionCalls || functionCalls.length === 0) {
      finalAnswer = (response.text ?? '').trim();
      break;
    }

    if (candidateContent) {
      contents.push(candidateContent);
    }

    const functionResponseParts: Part[] = [];

    for (const fc of functionCalls) {
      const args = (fc.args ?? {}) as Record<string, unknown>;

      if (fc.name === 'run_sql_query') {
        const sql = String(args.sql ?? '');
        const purpose = String(args.purpose ?? 'Query ledger data');
        const result = await runReadOnlySqlOnSnapshot(req.snapshot, sql, purpose);
        sqlQueries.push(result.audit);

        if (!result.audit.error && result.columns.length > 0 && result.rows.length > 0) {
          lastSuccessfulTable = {
            columns: result.columns,
            currencyColumns: inferCurrencyColumns(result.columns),
            rows: result.rows,
          };
        }

        const modelRows = compactRowsForModel(result.rows);
        const responsePayload = result.audit.error
          ? {
              ok: false,
              error: result.audit.error,
            }
          : {
              ok: true,
              columns: result.columns,
              totalRowCount: result.totalRowCount,
              rowsReturnedToModel: modelRows.length,
              truncatedForModel: result.totalRowCount > modelRows.length,
              rows: modelRows,
              ...(result.totalRowCount > modelRows.length
                ? {
                    note: 'The UI table already displays up to 200 full rows for the user. Use SQL SUM/COUNT/GROUP BY if you need exact totals across all rows.',
                  }
                : {}),
            };

        functionResponseParts.push({
          functionResponse: {
            id: fc.id,
            name: fc.name,
            response: responsePayload,
          },
        });
      } else if (fc.name === 'set_visual_output') {
        const chartTypeRaw = String(args.chartType ?? 'none').toLowerCase();
        const chartData = safeParseJsonArray(args.chartDataJson);

        if (
          (chartTypeRaw === 'bar' || chartTypeRaw === 'pie' || chartTypeRaw === 'line') &&
          chartData &&
          chartData.length > 0
        ) {
          const xKey = String(args.xKey ?? Object.keys(chartData[0])[0] ?? 'label');
          const valueKey = String(args.valueKey ?? Object.keys(chartData[0])[1] ?? 'value');
          const secondaryValueKey = args.secondaryValueKey
            ? String(args.secondaryValueKey)
            : undefined;
          const valueFormat = args.valueFormat === 'count' ? 'count' : 'currency';

          explicitChartSpec = {
            chartType: chartTypeRaw,
            title: String(args.chartTitle ?? 'Ledger Breakdown'),
            subtitle: args.chartSubtitle ? String(args.chartSubtitle) : undefined,
            xKey,
            valueKey,
            secondaryValueKey,
            valueFormat,
            data: chartData,
          };
        }

        const tableRows = safeParseJsonArray(args.tableRowsJson);
        const tableCols = Array.isArray(args.tableColumns)
          ? args.tableColumns.map(String).filter(Boolean)
          : tableRows && tableRows.length > 0
            ? Object.keys(tableRows[0])
            : [];

        if (tableRows && tableRows.length > 0 && tableCols.length > 0) {
          const explicitCurrencyCols = Array.isArray(args.currencyColumns)
            ? args.currencyColumns.map(String)
            : inferCurrencyColumns(tableCols);
          explicitTableData = {
            columns: tableCols,
            currencyColumns: explicitCurrencyCols,
            rows: tableRows,
          };
        }

        if (Array.isArray(args.followUpPrompts)) {
          followUpPrompts = args.followUpPrompts
            .map(String)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 3);
        }

        functionResponseParts.push({
          functionResponse: {
            id: fc.id,
            name: fc.name,
            response: { ok: true, attached: true },
          },
        });
      }
    }

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });
  }

  if (!finalAnswer) {
    const { response: fallbackResp } = await generateContentWithRetryAndFallback({
      generateFn: (params) => ai.models.generateContent(params),
      models: getModelCandidates(),
      buildRequest: (model) => ({
        model,
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
        },
      }),
    });
    finalAnswer = (fallbackResp.text ?? 'Query completed.').trim();
  }

  const finalTable = explicitTableData ?? lastSuccessfulTable;

  if (followUpPrompts.length === 0) {
    followUpPrompts = [
      'Show unlinked Bank expenses grouped by Source',
      'Compare Paid vs Pending expenses by Category',
      'Plot monthly spending trend as a bar chart',
    ];
  }

  return {
    answer: finalAnswer,
    sqlQueries,
    chartSpec: explicitChartSpec,
    tableData: finalTable,
    followUpPrompts,
  };
}

export { formatGeminiError };
