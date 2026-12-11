import type {
  IncomeCsvColumnMapping,
  IncomeLookups,
  IncomeRecord,
  StagedIncomeBatchSummary,
  UploadedIncomeCsv,
} from '../types/income.ts';
import { normalizeDate, parseSignedAmount } from './statementProcessor.ts';

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function hashDeterministic(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined =
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h1 >>> 0).toString(16).padStart(8, '0');
  return combined.slice(0, 12).toUpperCase();
}

export function generateManualIncomeId(existingIds: Set<string>): string {
  for (let attempt = 0; attempt < 25; attempt++) {
    const stamp = Date.now().toString(36).toUpperCase();
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    const candidate = `INC-${stamp}-${rand}`;
    if (!existingIds.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `INC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

function findHeader(
  headers: string[],
  exactAliases: string[],
  includesAliases: string[] = []
): string | null {
  const normPairs = headers.map((h) => ({ raw: h, norm: normalizeKey(h) }));

  for (const alias of exactAliases) {
    const match = normPairs.find((p) => p.norm === alias);
    if (match) return match.raw;
  }

  for (const alias of includesAliases) {
    const match = normPairs.find((p) => p.norm.includes(alias));
    if (match) return match.raw;
  }

  return null;
}

export function detectIncomeCsvMapping(headers: string[]): {
  mapping: IncomeCsvColumnMapping;
  status: 'ready' | 'needs-mapping';
} {
  const incIdCol = findHeader(
    headers,
    [
      'incid',
      'incomeid',
      'uniqueid',
      'id',
      'itemid',
      'recordid',
      'transactionid',
      'txid',
      'receiptid',
      'orderid',
    ],
    ['incid', 'incomeid', 'uniqueid']
  );

  const dateCol = findHeader(
    headers,
    [
      'date',
      'incomedate',
      'transactiondate',
      'receiveddate',
      'depositdate',
      'paymentdate',
      'submitteddate',
      'createddate',
      'timestamp',
    ],
    ['date']
  );

  const amountCol = findHeader(
    headers,
    [
      'amount',
      'incomeamount',
      'totalamount',
      'total',
      'amountusd',
      'netamount',
      'grossamount',
      'receivedamount',
      'usd',
    ],
    ['amount', 'total']
  );

  const categoryCol = findHeader(
    headers,
    ['category', 'incomecategory', 'cat'],
    ['category']
  );

  const subCategoryCol = findHeader(
    headers,
    ['subcategory', 'subcat', 'incomesubcategory'],
    ['subcat']
  );

  const descriptionCol = findHeader(
    headers,
    [
      'description',
      'desc',
      'details',
      'memo',
      'itemdescription',
      'item',
      'summary',
      'purpose',
      'title',
      'donorname',
    ],
    ['description', 'detail', 'memo']
  );

  const statusCol = findHeader(
    headers,
    ['status', 'incomestatus', 'paymentstatus', 'approvalstatus', 'state'],
    ['status']
  );

  const pujaCol = findHeader(
    headers,
    ['puja', 'pujaname', 'event', 'festival', 'occasion'],
    ['puja', 'event']
  );

  const paymentModeCol = findHeader(
    headers,
    [
      'paymentmode',
      'paymentmethod',
      'paymode',
      'modeofpayment',
      'method',
      'paymenttype',
      'paidvia',
    ],
    ['paymentmode', 'paymentmethod', 'paymode']
  );

  const reconSourceCol = findHeader(headers, ['reconsource'], ['reconsource']);
  const reconSourceIdCol = findHeader(
    headers,
    ['reconsourceid', 'reconid'],
    ['reconsourceid']
  );

  const notesCol = findHeader(
    headers,
    ['notes', 'note', 'remarks', 'comments', 'donor', 'payer', 'member'],
    ['note', 'remark', 'comment']
  );

  const mapping: IncomeCsvColumnMapping = {
    incIdCol,
    dateCol,
    amountCol,
    categoryCol,
    subCategoryCol,
    descriptionCol,
    statusCol,
    pujaCol,
    paymentModeCol,
    reconSourceCol,
    reconSourceIdCol,
    notesCol,
  };

  // Minimum auto-ready requirement: Date and Amount mapped (Status/Category/Description can be mapped or defaulted if needed,
  // but require Date, Amount, Category, Description, Status to match spec mandatory fields)
  const isReady = Boolean(
    dateCol && amountCol && categoryCol && descriptionCol
  );

  return {
    mapping,
    status: isReady ? 'ready' : 'needs-mapping',
  };
}

export function getIncomeSubCategoryOptions(
  lookups: IncomeLookups,
  category: string
): string[] {
  const trimmed = category.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  for (const [key, subs] of Object.entries(lookups.catSubcatMap)) {
    if (key.trim().toLowerCase() === lower) {
      return subs;
    }
  }
  return [];
}

function matchLookupValue(raw: string, allowed: string[]): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const match = allowed.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
  return match ?? trimmed;
}

export function processIncomeCsvs(
  files: UploadedIncomeCsv[],
  existingSheetIds: Set<string>,
  lookups: IncomeLookups
): {
  stagedRecords: IncomeRecord[];
  summary: StagedIncomeBatchSummary;
} {
  const summary: StagedIncomeBatchSummary = {
    totalRawRows: 0,
    invalidRows: 0,
    duplicateInCsv: 0,
    alreadyInSheet: 0,
    readyToAppend: 0,
    generatedIdsCount: 0,
  };

  const stagedRecords: IncomeRecord[] = [];
  const seenBatchIds = new Set<string>();
  const occurrenceCounters = new Map<string, number>();

  const defaultStatus = lookups.statuses[0] || 'Received';

  for (const file of files) {
    if (file.mappingStatus !== 'ready') continue;
    const m = file.mapping;

    for (const rawRow of file.rows) {
      const hasAnyValue = Object.values(rawRow).some((v) => String(v ?? '').trim() !== '');
      if (!hasAnyValue) continue;
      summary.totalRawRows++;

      const read = (col: string | null): string =>
        col ? String(rawRow[col] ?? '').trim() : '';

      const rawDate = read(m.dateCol);
      const rawAmount = read(m.amountCol);
      const normalizedDate = normalizeDate(rawDate);
      const parsedAmount = parseSignedAmount(rawAmount);

      if (!normalizedDate || parsedAmount === null || parsedAmount === 0) {
        summary.invalidRows++;
        continue;
      }

      const amount = Math.abs(parsedAmount);
      const category = matchLookupValue(read(m.categoryCol), lookups.categories);
      const subOptions = getIncomeSubCategoryOptions(lookups, category);
      const subCategory = matchLookupValue(read(m.subCategoryCol), subOptions);
      const description = read(m.descriptionCol);
      const rawStatus = read(m.statusCol);
      const status = matchLookupValue(rawStatus || defaultStatus, lookups.statuses);
      const puja = matchLookupValue(read(m.pujaCol), lookups.pujas);
      const paymentMode = matchLookupValue(read(m.paymentModeCol), lookups.paymentModes);
      const reconSource = read(m.reconSourceCol);
      const reconSourceId = read(m.reconSourceIdCol);
      const notes = read(m.notesCol);

      let incId = read(m.incIdCol);
      if (!incId) {
        const baseFingerprint = `${normalizedDate}|${Math.round(amount * 100)}|${category.toLowerCase()}|${description.toLowerCase()}`;
        const occ = (occurrenceCounters.get(baseFingerprint) ?? 0) + 1;
        occurrenceCounters.set(baseFingerprint, occ);
        incId = `INC-${hashDeterministic(`${baseFingerprint}#${occ}`)}`;
        summary.generatedIdsCount++;
      }

      const idKey = incId.toLowerCase();
      if (existingSheetIds.has(idKey)) {
        summary.alreadyInSheet++;
        continue;
      }

      if (seenBatchIds.has(idKey)) {
        summary.duplicateInCsv++;
        continue;
      }

      seenBatchIds.add(idKey);
      stagedRecords.push({
        sheetRowNumber: null,
        incId,
        date: normalizedDate,
        amount,
        category,
        subCategory,
        description,
        status,
        puja,
        paymentMode,
        reconSource,
        reconSourceId,
        isRecon: 'No',
        notes,
        sourceOrigin: 'csv',
        sourceFileName: file.fileName,
      });
    }
  }

  summary.readyToAppend = stagedRecords.length;
  return { stagedRecords, summary };
}
