import type { CategoryBudgetRecord, ExpenseLookups, ExpenseRecord } from './expense.ts';
import type { NormalizedTransaction } from './statement.ts';

export type UserRole = 'Admin' | 'Viewer';
export type AuthMode = 'Google sign-in' | 'OTP';

export interface AuthSessionUser {
  email: string;
  name: string;
  role: UserRole;
  authMode: AuthMode;
}

export interface AccessControlEntry {
  email: string;
  name: string;
  role: UserRole;
  authMode: AuthMode;
  isActive: boolean;
  sheetRowNumber: number;
}

export interface AuthConfigStatus {
  otpEnabled: boolean;
  serviceAccountConfigured: boolean;
  serviceAccountReason?: string;
  otpMailerConfigured: boolean;
  usersSpreadsheetId: string;
}

export interface AuthSessionResponse {
  sessionToken: string;
  user: AuthSessionUser;
  expiresAt: string;
}

export interface ChatbotServerDataResponse {
  records: ExpenseRecord[];
  lookups: ExpenseLookups;
  budgets: CategoryBudgetRecord[];
  bankPujaTransactions: NormalizedTransaction[];
  bankRegularTransactions: NormalizedTransaction[];
  loadedAt: string;
}
