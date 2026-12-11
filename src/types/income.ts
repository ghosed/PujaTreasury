export interface IncomeRecord {
  /** 1-based row number inside the Google Sheet tab, or null if not yet saved */
  sheetRowNumber: number | null;
  incId: string;
  date: string; // YYYY-MM-DD
  amount: number; // positive USD amount
  category: string;
  subCategory: string;
  description: string;
  status: string;
  puja: string;
  paymentMode: string;
  reconSource: string;
  reconSourceId: string;
  /** Reconciliation status flag ('Yes' | 'No') stored in Income_Ledger */
  isRecon: 'Yes' | 'No';
  /** Optional notes stored in Income_Ledger */
  notes: string;
  /** Preserves original raw row cells from Google Sheets so extra columns are never lost */
  rawRowValues?: Array<string | number>;
  /** Tracks origin for UI badges */
  sourceOrigin: 'sheet' | 'csv' | 'manual';
  sourceFileName?: string;
}

export interface IncomeLookups {
  categories: string[];
  statuses: string[];
  pujas: string[];
  paymentModes: string[];
  /** Map from Category name -> allowed Sub Category options (from CatSubcat tab) */
  catSubcatMap: Record<string, string[]>;
}

export interface IncomeSheetMeta {
  spreadsheetId: string;
  spreadsheetTitle: string;
  ledgerTabName: string;
  ledgerTabExists: boolean;
  needsHeader: boolean;
  hasIsReconHeader: boolean;
  isReconColIndex: number;
  hasNotesHeader: boolean;
  notesColIndex: number;
  columnHeaders: string[];
  lookUpTabName: string | null;
  catSubcatTabName: string | null;
}

export interface IncomeCsvColumnMapping {
  incIdCol: string | null;
  dateCol: string | null;
  amountCol: string | null;
  categoryCol: string | null;
  subCategoryCol: string | null;
  descriptionCol: string | null;
  statusCol: string | null;
  pujaCol: string | null;
  paymentModeCol: string | null;
  reconSourceCol: string | null;
  reconSourceIdCol: string | null;
  notesCol: string | null;
}

export interface UploadedIncomeCsv {
  id: string;
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
  mapping: IncomeCsvColumnMapping;
  mappingStatus: 'ready' | 'needs-mapping';
}

export interface StagedIncomeBatchSummary {
  totalRawRows: number;
  invalidRows: number;
  duplicateInCsv: number;
  alreadyInSheet: number;
  readyToAppend: number;
  generatedIdsCount: number;
}

export type IncomeMutationAction =
  | {
      kind: 'bulk-append';
      records: IncomeRecord[];
      summary: StagedIncomeBatchSummary;
    }
  | {
      kind: 'manual-create';
      record: IncomeRecord;
    }
  | {
      kind: 'edit-update';
      original: IncomeRecord;
      updated: IncomeRecord;
    };
