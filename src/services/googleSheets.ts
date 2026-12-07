import type {
  AccountType,
  NormalizedTransaction,
  SyncPlan,
  SyncResult,
  TransactionType,
} from '../types/statement.ts';
import {
  categorizeSource,
  normalizeBankExpenseCategory,
  normalizeDate,
  parseSignedAmount,
} from '../utils/statementProcessor.ts';

export const TARGET_SPREADSHEET_ID = '14lgrbcSnwPGu1nJei2_ndru9Qp0HzQwNR4mhUX6xY7s';

export const SHEET_HEADERS = [
  'Unique Transaction ID',
  'Date',
  'Amount',
  'Transaction Type',
  'Description',
  'Reference #',
  'Source',
  'Target ID',
  'Is_Recon',
  'Category',
  'Notes',
] as const;

export class SheetsApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'SheetsApiError';
    this.status = status;
  }
}

interface SpreadsheetMetadata {
  properties?: { title?: string };
  sheets?: Array<{
    properties?: {
      sheetId?: number;
      title?: string;
    };
  }>;
}

function colIndexToA1(index: number): string {
  let col = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeIsRecon(raw: unknown): 'Yes' | 'No' {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'yes' || v === 'true' || v === 'y') return 'Yes';
  return 'No';
}

function resolveBankExtraColumns(headerRow: Array<string | number>): {
  descriptionColIndex: number;
  referenceColIndex: number;
  sourceColIndex: number;
  bankColIndex?: number;
  hasTargetIdHeader: boolean;
  targetIdColIndex: number;
  hasIsReconHeader: boolean;
  isReconColIndex: number;
  hasCategoryHeader: boolean;
  categoryColIndex: number;
  hasNotesHeader: boolean;
  notesColIndex: number;
} {
  const normHeaders = headerRow.map((cell) => normalizeHeader(String(cell ?? '')));
  let nextAppendIdx = Math.max(headerRow.length, 7);

  const foundDescIdx = normHeaders.findIndex((h) => h === 'description' || h === 'desc');
  const descriptionColIndex = foundDescIdx !== -1 ? foundDescIdx : 4;

  const foundRefIdx = normHeaders.findIndex(
    (h) =>
      h === 'reference' ||
      h === 'referenceno' ||
      h === 'referencenumber' ||
      h === 'ref' ||
      h === 'refno' ||
      h === 'refnumber'
  );
  const referenceColIndex = foundRefIdx !== -1 ? foundRefIdx : 5;

  const foundSourceIdx = normHeaders.findIndex((h) => h === 'source');
  const sourceColIndex = foundSourceIdx !== -1 ? foundSourceIdx : 6;

  const foundTargetIdx = normHeaders.findIndex((h) => h === 'targetid');
  const hasTargetIdHeader = foundTargetIdx !== -1;
  const targetIdColIndex = hasTargetIdHeader ? foundTargetIdx : nextAppendIdx++;

  const foundIsReconIdx = normHeaders.findIndex((h) => h === 'isrecon');
  const hasIsReconHeader = foundIsReconIdx !== -1;
  const isReconColIndex = hasIsReconHeader ? foundIsReconIdx : nextAppendIdx++;

  const foundCategoryIdx = normHeaders.findIndex((h) => h === 'category');
  const hasCategoryHeader = foundCategoryIdx !== -1;
  const categoryColIndex = hasCategoryHeader ? foundCategoryIdx : nextAppendIdx++;

  const foundNotesIdx = normHeaders.findIndex((h) => h === 'notes' || h === 'note');
  const hasNotesHeader = foundNotesIdx !== -1;
  const notesColIndex = hasNotesHeader ? foundNotesIdx : nextAppendIdx++;

  const foundBankIdx = normHeaders.findIndex((h) => h === 'bank' || h === 'bankname');
  const bankColIndex = foundBankIdx !== -1 ? foundBankIdx : undefined;

  return {
    descriptionColIndex,
    referenceColIndex,
    sourceColIndex,
    bankColIndex,
    hasTargetIdHeader,
    targetIdColIndex,
    hasIsReconHeader,
    isReconColIndex,
    hasCategoryHeader,
    categoryColIndex,
    hasNotesHeader,
    notesColIndex,
  };
}

async function sheetsFetch<T>(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let errorMessage = `Google Sheets API error (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.error?.message) {
        errorMessage = errBody.error.message;
      }
    } catch {
      // keep fallback message
    }
    throw new SheetsApiError(errorMessage, res.status);
  }

  return (await res.json()) as T;
}

export interface BankSheetColumnLayout {
  hasHeaderRow?: boolean;
  descriptionColIndex?: number;
  referenceColIndex?: number;
  sourceColIndex?: number;
  bankColIndex?: number;
  hasTargetIdHeader: boolean;
  targetIdColIndex: number;
  hasIsReconHeader: boolean;
  isReconColIndex: number;
  hasCategoryHeader: boolean;
  categoryColIndex: number;
  hasNotesHeader: boolean;
  notesColIndex: number;
}

export interface LoadedSheetLedger extends BankSheetColumnLayout {
  spreadsheetTitle: string;
  tabExists: boolean;
  hasHeaderRow: boolean;
  transactions: NormalizedTransaction[];
  existingIds: Set<string>;
}

export interface InspectedBankSheetRows {
  hasHeaderRow: boolean;
  needsHeader: boolean;
  writeHeaderAtRow1: boolean;
  layout: BankSheetColumnLayout;
  existingIds: Set<string>;
}

function isBankCoreHeaderRow(firstRow: Array<string | number>): boolean {
  const c0 = normalizeHeader(String(firstRow[0] ?? ''));
  const c1 = normalizeHeader(String(firstRow[1] ?? ''));
  return (
    c0 === 'uniquetransactionid' ||
    c0 === 'uniqueid' ||
    c0 === 'transactionid' ||
    c1 === 'date'
  );
}

/**
 * Inspects raw rows from a Bank_Ledger tab (e.g. 'Puja' or 'Regular') to determine
 * header state, column layout, and existing transaction IDs consistently across
 * fetchSheetLedger and prepareSyncPlan.
 */
export function inspectBankSheetRows(
  rows: Array<Array<string | number>>
): InspectedBankSheetRows {
  const defaultLayout: BankSheetColumnLayout = {
    hasHeaderRow: false,
    descriptionColIndex: 4,
    referenceColIndex: 5,
    sourceColIndex: 6,
    hasTargetIdHeader: false,
    targetIdColIndex: 7,
    hasIsReconHeader: false,
    isReconColIndex: 8,
    hasCategoryHeader: false,
    categoryColIndex: 9,
    hasNotesHeader: false,
    notesColIndex: 10,
  };

  const nonEmptyRows = rows.filter((row) =>
    (row ?? []).some((cell) => String(cell ?? '').trim() !== '')
  );
  if (nonEmptyRows.length === 0) {
    return {
      hasHeaderRow: false,
      needsHeader: true,
      writeHeaderAtRow1: false,
      layout: defaultLayout,
      existingIds: new Set(),
    };
  }

  const firstRow = rows[0] ?? [];
  const hasHeaderRow = isBankCoreHeaderRow(firstRow);
  const existingIds = new Set<string>();

  if (hasHeaderRow) {
    const resolved = resolveBankExtraColumns(firstRow);
    for (let i = 1; i < rows.length; i++) {
      const val = String(rows[i]?.[0] ?? '').trim();
      if (val && !isBankCoreHeaderRow(rows[i] ?? [])) {
        existingIds.add(val);
      }
    }
    return {
      hasHeaderRow: true,
      needsHeader: false,
      writeHeaderAtRow1: false,
      layout: {
        hasHeaderRow: true,
        ...resolved,
      },
      existingIds,
    };
  }

  // Row 1 does not contain a core header (A1..G1). Check if there are any data rows at all.
  const hasAnyDataRows = rows.slice(1).some((row) =>
    (row ?? []).some((cell) => String(cell ?? '').trim() !== '')
  );
  const firstRowCoreEmpty = firstRow
    .slice(0, 7)
    .every((cell) => String(cell ?? '').trim() === '');

  // If Row 1 only has stray partial headers (e.g. H1:K1) and zero data rows, repair Row 1 cleanly via PUT.
  if (!hasAnyDataRows && firstRowCoreEmpty) {
    return {
      hasHeaderRow: false,
      needsHeader: true,
      writeHeaderAtRow1: true,
      layout: defaultLayout,
      existingIds,
    };
  }

  // Otherwise there are headerless data rows starting at Row 1; collect existing IDs from column A.
  for (const row of rows) {
    const val = String(row?.[0] ?? '').trim();
    if (val) {
      existingIds.add(val);
    }
  }

  return {
    hasHeaderRow: false,
    needsHeader: false,
    writeHeaderAtRow1: false,
    layout: defaultLayout,
    existingIds,
  };
}

export async function fetchSheetLedger(
  accessToken: string,
  spreadsheetId: string,
  tabName: AccountType
): Promise<LoadedSheetLedger> {
  const meta = await sheetsFetch<SpreadsheetMetadata>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=properties.title,sheets.properties`,
    accessToken
  );

  const spreadsheetTitle = meta.properties?.title || 'Bank Statements';
  const existingTabs = meta.sheets?.map((s) => s.properties?.title).filter(Boolean) ?? [];
  const tabExists = existingTabs.includes(tabName);

  const existingIds = new Set<string>();
  const transactions: NormalizedTransaction[] = [];

  if (!tabExists) {
    return {
      spreadsheetTitle,
      tabExists: false,
      hasHeaderRow: false,
      descriptionColIndex: 4,
      referenceColIndex: 5,
      sourceColIndex: 6,
      hasTargetIdHeader: false,
      targetIdColIndex: 7,
      hasIsReconHeader: false,
      isReconColIndex: 8,
      hasCategoryHeader: false,
      categoryColIndex: 9,
      hasNotesHeader: false,
      notesColIndex: 10,
      transactions,
      existingIds,
    };
  }

  const safeTab = `'${tabName.replace(/'/g, "''")}'`;
  const range = encodeURIComponent(`${safeTab}!A:Z`);
  const valuesResp = await sheetsFetch<{ values?: Array<Array<string | number>> }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${range}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,
    accessToken
  );

  const rows = valuesResp.values ?? [];
  const inspected = inspectBankSheetRows(rows);
  const hasHeaderRow = inspected.hasHeaderRow;
  const layout = inspected.layout;

  for (let i = hasHeaderRow ? 1 : 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((cell) => String(cell ?? '').trim() === '')) {
      continue;
    }

    const col0 = String(row[0] ?? '').trim();
    const col1 = String(row[1] ?? '').trim();

    const normalizedDate = normalizeDate(col1) || col1;
    const rawAmount = row[2];
    let amount: number | null = null;
    if (typeof rawAmount === 'number' && Number.isFinite(rawAmount)) {
      amount = rawAmount;
    } else if (rawAmount !== undefined && rawAmount !== null) {
      amount = parseSignedAmount(String(rawAmount));
    }

    if (!normalizedDate || amount === null) {
      continue;
    }

    const rawType = String(row[3] ?? '').trim();
    const transactionType: TransactionType =
      rawType === 'Income' || rawType === 'Expense'
        ? rawType
        : amount >= 0
          ? 'Income'
          : 'Expense';

    const description = String(row[layout.descriptionColIndex ?? 4] ?? '').trim();
    const referenceNumber = String(row[layout.referenceColIndex ?? 5] ?? '').trim();
    const rawSource = String(row[layout.sourceColIndex ?? 6] ?? '').trim();
    const source = rawSource || categorizeSource(description);
    const targetId = String(row[layout.targetIdColIndex] ?? '').trim();
    const rawIsRecon = layout.hasIsReconHeader ? row[layout.isReconColIndex] : '';
    const isRecon: 'Yes' | 'No' =
      String(rawIsRecon ?? '').trim() !== '' ? normalizeIsRecon(rawIsRecon) : 'No';
    const category = layout.hasCategoryHeader
      ? String(row[layout.categoryColIndex] ?? '').trim()
      : '';
    const notes = layout.hasNotesHeader
      ? String(row[layout.notesColIndex] ?? '').trim()
      : '';
    const bank =
      typeof layout.bankColIndex === 'number'
        ? String(row[layout.bankColIndex] ?? '').trim()
        : '';
    const uniqueId = col0 || `SHEET-${tabName.toUpperCase()}-${i + 1}`;

    if (col0) {
      existingIds.add(col0);
    }

    transactions.push({
      rowKey: `sheet-${tabName}-${i}-${uniqueId}`,
      flagKey: uniqueId,
      uniqueId,
      date: normalizedDate,
      amount,
      amountCents: Math.round(amount * 100),
      transactionType,
      description,
      referenceNumber,
      source,
      sourceFile: `Google Sheet (${tabName})`,
      occurrenceIndex: 1,
      reviewStatus: 'ok',
      syncStatus: 'already-in-sheet',
      targetId,
      isRecon,
      category,
      notes,
      ...(bank ? { bank } : {}),
      sheetRowNumber: i + 1,
    });
  }

  return {
    spreadsheetTitle,
    tabExists: true,
    ...layout,
    hasHeaderRow,
    transactions,
    existingIds,
  };
}

export async function prepareSyncPlan(
  accessToken: string,
  spreadsheetId: string,
  tabName: AccountType,
  transactions: NormalizedTransaction[]
): Promise<{ plan: SyncPlan; existingIds: Set<string> }> {
  const meta = await sheetsFetch<SpreadsheetMetadata>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=properties.title,sheets.properties`,
    accessToken
  );

  const spreadsheetTitle = meta.properties?.title || 'Bank Statements';
  const existingTabs = meta.sheets?.map((s) => s.properties?.title).filter(Boolean) ?? [];
  const tabExists = existingTabs.includes(tabName);

  let existingIds = new Set<string>();
  let needsHeader = true;
  let writeHeaderAtRow1 = false;
  let layout: BankSheetColumnLayout = {
    hasHeaderRow: false,
    descriptionColIndex: 4,
    referenceColIndex: 5,
    sourceColIndex: 6,
    hasTargetIdHeader: false,
    targetIdColIndex: 7,
    hasIsReconHeader: false,
    isReconColIndex: 8,
    hasCategoryHeader: false,
    categoryColIndex: 9,
    hasNotesHeader: false,
    notesColIndex: 10,
  };

  if (tabExists) {
    const safeTab = `'${tabName.replace(/'/g, "''")}'`;
    const range = encodeURIComponent(`${safeTab}!A:Z`);
    const valuesResp = await sheetsFetch<{ values?: string[][] }>(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${range}`,
      accessToken
    );

    const rows = valuesResp.values ?? [];
    const inspected = inspectBankSheetRows(rows);
    needsHeader = inspected.needsHeader;
    writeHeaderAtRow1 = inspected.writeHeaderAtRow1;
    layout = inspected.layout;
    existingIds = inspected.existingIds;
  }

  const unresolvedFlaggedCount = transactions.filter(
    (tx) => tx.reviewStatus === 'flagged-duplicate'
  ).length;

  const eligible = transactions.filter(
    (tx) => tx.reviewStatus === 'ok' || tx.reviewStatus === 'kept-distinct'
  );

  const toAppend: NormalizedTransaction[] = [];
  const skippedAlreadySynced: NormalizedTransaction[] = [];

  for (const tx of eligible) {
    if (existingIds.has(tx.uniqueId)) {
      skippedAlreadySynced.push(tx);
    } else {
      toAppend.push(tx);
    }
  }

  return {
    plan: {
      spreadsheetId,
      spreadsheetTitle,
      tabName,
      tabExists,
      needsHeader,
      writeHeaderAtRow1,
      descriptionColIndex: layout.descriptionColIndex ?? 4,
      referenceColIndex: layout.referenceColIndex ?? 5,
      sourceColIndex: layout.sourceColIndex ?? 6,
      needsTargetIdHeader: !needsHeader && !layout.hasTargetIdHeader,
      targetIdColIndex: layout.targetIdColIndex,
      needsIsReconHeader: !needsHeader && !layout.hasIsReconHeader,
      isReconColIndex: layout.isReconColIndex,
      needsCategoryHeader: !needsHeader && !layout.hasCategoryHeader,
      categoryColIndex: layout.categoryColIndex,
      needsNotesHeader: !needsHeader && !layout.hasNotesHeader,
      notesColIndex: layout.notesColIndex,
      existingIdsCount: existingIds.size,
      toAppend,
      skippedAlreadySynced,
      unresolvedFlaggedCount,
    },
    existingIds,
  };
}

export async function executeSyncPlan(
  accessToken: string,
  plan: SyncPlan
): Promise<SyncResult> {
  const {
    spreadsheetId,
    tabName,
    tabExists,
    needsHeader,
    writeHeaderAtRow1 = false,
    descriptionColIndex = 4,
    referenceColIndex = 5,
    sourceColIndex = 6,
    needsTargetIdHeader,
    targetIdColIndex = 7,
    needsIsReconHeader,
    isReconColIndex = 8,
    needsCategoryHeader,
    categoryColIndex = 9,
    needsNotesHeader,
    notesColIndex = 10,
    toAppend,
    skippedAlreadySynced,
  } = plan;

  const safeTab = `'${tabName.replace(/'/g, "''")}'`;

  if (!tabExists) {
    await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: tabName,
                },
              },
            },
          ],
        }),
      }
    );
  } else if (needsHeader && writeHeaderAtRow1) {
    const headerRange = encodeURIComponent(`${safeTab}!A1:${colIndexToA1(SHEET_HEADERS.length - 1)}1`);
    await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${headerRange}?valueInputOption=USER_ENTERED`,
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [[...SHEET_HEADERS]],
        }),
      }
    );
  } else if (
    !needsHeader &&
    (needsTargetIdHeader || needsIsReconHeader || needsCategoryHeader || needsNotesHeader)
  ) {
    const headerData: Array<{ range: string; values: string[][] }> = [];
    if (needsTargetIdHeader) {
      headerData.push({
        range: `${safeTab}!${colIndexToA1(targetIdColIndex)}1`,
        values: [['Target ID']],
      });
    }
    if (needsIsReconHeader) {
      headerData.push({
        range: `${safeTab}!${colIndexToA1(isReconColIndex)}1`,
        values: [['Is_Recon']],
      });
    }
    if (needsCategoryHeader) {
      headerData.push({
        range: `${safeTab}!${colIndexToA1(categoryColIndex)}1`,
        values: [['Category']],
      });
    }
    if (needsNotesHeader) {
      headerData.push({
        range: `${safeTab}!${colIndexToA1(notesColIndex)}1`,
        values: [['Notes']],
      });
    }

    if (headerData.length > 0) {
      await sheetsFetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values:batchUpdate`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({
            valueInputOption: 'USER_ENTERED',
            data: headerData,
          }),
        }
      );
    }
  }

  const maxColIdx = Math.max(
    descriptionColIndex,
    referenceColIndex,
    sourceColIndex,
    targetIdColIndex,
    isReconColIndex,
    categoryColIndex,
    notesColIndex
  );
  const rowsToWrite: Array<Array<string | number>> = [];
  if (needsHeader && !writeHeaderAtRow1) {
    rowsToWrite.push([...SHEET_HEADERS]);
  }

  for (const tx of toAppend) {
    const safeReference = tx.referenceNumber ? `'${tx.referenceNumber}` : '';
    const row: Array<string | number> = [];
    while (row.length <= maxColIdx) {
      row.push('');
    }
    row[0] = tx.uniqueId;
    row[1] = tx.date;
    row[2] = tx.amount;
    row[3] = tx.transactionType;
    row[descriptionColIndex] = tx.description;
    row[referenceColIndex] = safeReference;
    row[sourceColIndex] = tx.source;
    row[targetIdColIndex] = tx.targetId ?? '';
    row[isReconColIndex] = tx.isRecon ?? 'No';
    row[categoryColIndex] = normalizeBankExpenseCategory(tx.transactionType, tx.category);
    row[notesColIndex] = tx.notes ?? '';
    rowsToWrite.push(row);
  }

  if (rowsToWrite.length > 0) {
    const CHUNK_SIZE = 500;
    const safeTab = `'${tabName.replace(/'/g, "''")}'`;
    const range = encodeURIComponent(`${safeTab}!A1`);

    for (let i = 0; i < rowsToWrite.length; i += CHUNK_SIZE) {
      const chunk = rowsToWrite.slice(i, i + CHUNK_SIZE);
      await sheetsFetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({
            majorDimension: 'ROWS',
            values: chunk,
          }),
        }
      );
    }
  }

  return {
    tabName,
    spreadsheetId,
    appendedCount: toAppend.length,
    skippedCount: skippedAlreadySynced.length,
    syncedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  };
}

export interface BankReconcileRowUpdate {
  sheetRowNumber: number;
  description?: string;
  referenceNumber?: string;
  source?: string;
  targetId?: string;
  isRecon?: 'Yes' | 'No';
  category?: string;
  notes?: string;
}

export async function batchUpdateBankReconciliation(
  accessToken: string,
  spreadsheetId: string,
  tabName: AccountType,
  layout: BankSheetColumnLayout,
  updates: BankReconcileRowUpdate[]
): Promise<number> {
  const safeTab = `'${tabName.replace(/'/g, "''")}'`;
  const data: Array<{ range: string; values: string[][] }> = [];

  if (!layout.hasTargetIdHeader) {
    data.push({
      range: `${safeTab}!${colIndexToA1(layout.targetIdColIndex)}1`,
      values: [['Target ID']],
    });
  }
  if (!layout.hasIsReconHeader) {
    data.push({
      range: `${safeTab}!${colIndexToA1(layout.isReconColIndex)}1`,
      values: [['Is_Recon']],
    });
  }
  if (!layout.hasCategoryHeader) {
    data.push({
      range: `${safeTab}!${colIndexToA1(layout.categoryColIndex)}1`,
      values: [['Category']],
    });
  }
  if (!layout.hasNotesHeader) {
    data.push({
      range: `${safeTab}!${colIndexToA1(layout.notesColIndex)}1`,
      values: [['Notes']],
    });
  }

  const descColA1 = colIndexToA1(layout.descriptionColIndex ?? 4);
  const refColA1 = colIndexToA1(layout.referenceColIndex ?? 5);
  const sourceColA1 = colIndexToA1(layout.sourceColIndex ?? 6);

  let rowUpdatesCount = 0;
  for (const upd of updates) {
    if (!upd.sheetRowNumber || upd.sheetRowNumber < 1) continue;
    let touched = false;
    if (upd.description !== undefined) {
      data.push({
        range: `${safeTab}!${descColA1}${upd.sheetRowNumber}`,
        values: [[upd.description]],
      });
      touched = true;
    }
    if (upd.referenceNumber !== undefined) {
      data.push({
        range: `${safeTab}!${refColA1}${upd.sheetRowNumber}`,
        values: [[upd.referenceNumber]],
      });
      touched = true;
    }
    if (upd.source !== undefined) {
      data.push({
        range: `${safeTab}!${sourceColA1}${upd.sheetRowNumber}`,
        values: [[upd.source]],
      });
      touched = true;
    }
    if (upd.targetId !== undefined) {
      data.push({
        range: `${safeTab}!${colIndexToA1(layout.targetIdColIndex)}${upd.sheetRowNumber}`,
        values: [[upd.targetId]],
      });
      touched = true;
    }
    if (upd.isRecon !== undefined) {
      data.push({
        range: `${safeTab}!${colIndexToA1(layout.isReconColIndex)}${upd.sheetRowNumber}`,
        values: [[upd.isRecon]],
      });
      touched = true;
    }
    if (upd.category !== undefined) {
      data.push({
        range: `${safeTab}!${colIndexToA1(layout.categoryColIndex)}${upd.sheetRowNumber}`,
        values: [[upd.category]],
      });
      touched = true;
    }
    if (upd.notes !== undefined) {
      data.push({
        range: `${safeTab}!${colIndexToA1(layout.notesColIndex)}${upd.sheetRowNumber}`,
        values: [[upd.notes]],
      });
      touched = true;
    }
    if (touched) rowUpdatesCount++;
  }

  if (data.length === 0) return 0;

  const CHUNK_SIZE = 1000;
  for (let i = 0; i < data.length; i += CHUNK_SIZE) {
    const chunk = data.slice(i, i + CHUNK_SIZE);
    await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: chunk,
        }),
      }
    );
  }

  return rowUpdatesCount;
}

export interface BankLookUpCategories {
  expenseCategories: string[];
  incomeCategories: string[];
}

function uniqueCategoryList(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function parseBankLookUpRows(
  rows: Array<Array<string | number>>
): BankLookUpCategories {
  const nonEmptyRows = rows.filter((r) =>
    (r ?? []).some((cell) => String(cell ?? '').trim() !== '')
  );
  if (nonEmptyRows.length === 0) {
    return { expenseCategories: [], incomeCategories: [] };
  }

  let expenseCol = 0;
  let incomeCol = 1;
  let startIdx = 0;

  const scanLimit = Math.min(nonEmptyRows.length, 5);
  for (let r = 0; r < scanLimit; r++) {
    const row = (nonEmptyRows[r] ?? []).map((cell) => normalizeHeader(String(cell ?? '')));
    const expIdx = row.findIndex(
      (h) =>
        h === 'expense' ||
        h === 'expenses' ||
        h === 'category' ||
        h === 'categories' ||
        h.includes('expensecategor') ||
        h.includes('categoryexpense')
    );
    const incIdx = row.findIndex(
      (h) =>
        h === 'income' ||
        h === 'incomes' ||
        h.includes('incomecategor') ||
        h.includes('categoryincome')
    );

    if (expIdx !== -1 || incIdx !== -1) {
      if (expIdx !== -1) expenseCol = expIdx;
      if (incIdx !== -1) incomeCol = incIdx;
      startIdx = r + 1;
      break;
    }
  }

  const rawExpense: string[] = [];
  const rawIncome: string[] = [];

  for (let i = startIdx; i < nonEmptyRows.length; i++) {
    const row = nonEmptyRows[i] ?? [];
    const expVal = String(row[expenseCol] ?? '').trim();
    const incVal = String(row[incomeCol] ?? '').trim();
    if (expVal) rawExpense.push(expVal);
    if (incVal) rawIncome.push(incVal);
  }

  return {
    expenseCategories: uniqueCategoryList(rawExpense),
    incomeCategories: uniqueCategoryList(rawIncome),
  };
}

export async function fetchBankLookUpCategories(
  accessToken: string,
  spreadsheetId: string = TARGET_SPREADSHEET_ID
): Promise<BankLookUpCategories> {
  const meta = await sheetsFetch<SpreadsheetMetadata>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=sheets.properties`,
    accessToken
  );

  const lookupSheetTitle = meta.sheets
    ?.map((s) => s.properties?.title)
    .find((t) => Boolean(t && normalizeHeader(t) === 'lookup'));

  if (!lookupSheetTitle) {
    return { expenseCategories: [], incomeCategories: [] };
  }

  const safeTab = `'${lookupSheetTitle.replace(/'/g, "''")}'`;
  const range = encodeURIComponent(`${safeTab}!A:Z`);
  const resp = await sheetsFetch<{ values?: Array<Array<string | number>> }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${range}?valueRenderOption=FORMATTED_VALUE`,
    accessToken
  );

  return parseBankLookUpRows(resp.values ?? []);
}
