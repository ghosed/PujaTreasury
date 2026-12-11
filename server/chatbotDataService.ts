import type { ChatbotServerDataResponse } from '../src/types/auth.ts';
import {
  EXPENSE_SPREADSHEET_ID,
  fetchExpenseWorkspace,
} from '../src/services/expenseSheets.ts';
import {
  INCOME_SPREADSHEET_ID,
  fetchIncomeWorkspace,
} from '../src/services/incomeSheets.ts';
import {
  fetchSheetLedger,
  TARGET_SPREADSHEET_ID,
} from '../src/services/googleSheets.ts';
import { getServiceAccountAccessToken } from './googleServiceAccount.ts';

interface CachedChatbotData {
  data: ChatbotServerDataResponse;
  fetchedAtMs: number;
}

const DATA_CACHE_TTL_MS = 30_000;
let cachedData: CachedChatbotData | null = null;

export function clearChatbotDataCache(): void {
  cachedData = null;
}

export async function fetchServerChatbotData(options?: {
  forceRefresh?: boolean;
}): Promise<ChatbotServerDataResponse> {
  const now = Date.now();
  if (
    !options?.forceRefresh &&
    cachedData &&
    now - cachedData.fetchedAtMs < DATA_CACHE_TTL_MS
  ) {
    return cachedData.data;
  }

  const accessToken = await getServiceAccountAccessToken();

  const [expWorkspace, incomeWorkspace, pujaBank, regularBank] = await Promise.all([
    fetchExpenseWorkspace(accessToken, EXPENSE_SPREADSHEET_ID),
    fetchIncomeWorkspace(accessToken, INCOME_SPREADSHEET_ID).catch((err) => {
      console.warn(
        '[chatbotDataService] Income_Ledger fetch skipped:',
        err instanceof Error ? err.message : err
      );
      return null;
    }),
    fetchSheetLedger(accessToken, TARGET_SPREADSHEET_ID, 'Puja'),
    fetchSheetLedger(accessToken, TARGET_SPREADSHEET_ID, 'Regular'),
  ]);

  const data: ChatbotServerDataResponse = {
    records: expWorkspace.records,
    lookups: expWorkspace.lookups,
    budgets: expWorkspace.budgets ?? [],
    incomeRecords: incomeWorkspace?.records ?? [],
    incomeLookups: incomeWorkspace?.lookups ?? {
      categories: [],
      statuses: [],
      pujas: [],
      paymentModes: [],
      catSubcatMap: {},
    },
    incomeBudgets: incomeWorkspace?.budgets ?? [],
    bankPujaTransactions: pujaBank.transactions,
    bankRegularTransactions: regularBank.transactions,
    loadedAt: new Date().toISOString(),
  };

  cachedData = { data, fetchedAtMs: now };
  return data;
}
