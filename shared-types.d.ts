// Shared types between electron backend and React frontend

import type { LocalTables, TableName, Tables, TablesUpdate } from './tables';

export type ElectronToReactResponse<T> =
  | {
      success: true;
      data?: T;
    }
  | {
      success: false;
      error: string;
      stack: string | undefined;
    };

export interface LoanKey {
  serial: string;
  loan_no: number;
}

export interface SaveLoanInput {
  // The loan being edited, or null for a new loan.
  original: LoanKey | null;
  // released is kept from the loan being edited (0 for a new loan).
  bill: Omit<Tables['bills'], 'released'>;
  items: Omit<Tables['bill_items'], 'serial' | 'loan_no' | 'sort_order'>[];
}

export interface DailyEntryPairInput {
  main_code: number;
  sub_code: number;
  credit: number;
  debit: number;
  description: string | null;
}

// Everything one cashbook "Update" changed, saved together or not at all.
export interface DailyEntryChangesInput {
  creates: DailyEntryPairInput[];
  updates: {
    sort_order: number;
    old_sub_code: number;
    pair: DailyEntryPairInput;
  }[];
  deletes: { sort_order: number; main_code: number; sub_code: number }[];
}

// Sent to the renderer when a backup starts and ends. `errors` is empty when
// every table was backed up.
export type SyncStatusEvent =
  | { state: 'started' }
  | { state: 'ended'; lastSync: number; errors: string[] };

export interface VerifyRowDiff {
  key: string;
  columns: { column: string; local: unknown; remote: unknown }[];
}

export interface VerifyTableReport {
  table: TableName;
  status: 'match' | 'mismatch' | 'error';
  error?: string;
  localCount: number;
  remoteCount: number;
  // Rows still waiting to be backed up after the backup step ran.
  pendingCount: number;
  localHash: string;
  remoteHash: string;
  // Keys of the affected rows, e.g. "serial=A, loan_no=12".
  missingOnSupabase: string[];
  missingLocally: string[];
  different: VerifyRowDiff[];
  duplicateLocalKeys: number;
  duplicateRemoteKeys: number;
  missingRemoteColumns: string[];
}

export interface BackupVerifyReport {
  startedAt: string;
  finishedAt: string;
  backup: { ok: true } | { ok: false; error: string };
  tables: VerifyTableReport[];
  inSync: boolean;
}

export type BackupVerifyProgress =
  | { step: 'backup' }
  | { step: 'table'; table: TableName; index: number; total: number };

export type RestoreProgress =
  | { step: 'check' | 'write' | 'verify' }
  | { step: 'download'; table: TableName; index: number; total: number };

export interface RestoreReport {
  rowsRestored: number;
  // Written rows compared against the downloaded Supabase rows.
  tables: VerifyTableReport[];
  inSync: boolean;
}

declare global {
  interface Window {
    api: {
      db: {
        create: <K extends TableName>(
          table: K,
          record: Tables[K]
        ) => Promise<ElectronToReactResponse<null>>;
        createDailyEntries: (
          date: string,
          company: string,
          pairs: {
            main_code: number;
            sub_code: number;
            credit: number;
            debit: number;
            description: string | null;
          }[]
        ) => Promise<ElectronToReactResponse<null>>;
        deleteDailyEntry: (
          date: string,
          company: string,
          sort_order: number,
          main_code: number,
          sub_code: number
        ) => Promise<ElectronToReactResponse<null>>;
        updateDailyEntry: (
          date: string,
          company: string,
          sort_order: number,
          old_sub_code: number,
          pair: {
            main_code: number;
            sub_code: number;
            credit: number;
            debit: number;
            description: string | null;
          }
        ) => Promise<ElectronToReactResponse<null>>;
        saveDailyEntryChanges: (
          date: string,
          company: string,
          changes: DailyEntryChangesInput
        ) => Promise<ElectronToReactResponse<null>>;
        releaseLoan: (
          release: Tables['releases']
        ) => Promise<ElectronToReactResponse<null>>;
        unreleaseLoan: (
          serial: string,
          loan_no: number
        ) => Promise<ElectronToReactResponse<null>>;
        renameArea: (
          oldName: string,
          newName: string
        ) => Promise<ElectronToReactResponse<null>>;
        saveLoan: (
          input: SaveLoanInput
        ) => Promise<ElectronToReactResponse<null>>;
        deleteLoan: (loan: LoanKey) => Promise<ElectronToReactResponse<null>>;
        upsert: <K extends TableName>(
          table: K,
          record: Tables[K]
        ) => Promise<ElectronToReactResponse<null>>;
        read: <K extends TableName>(
          table: K,
          conditions: Partial<LocalTables<K>>,
          fields: keyof LocalTables<K> | '*' = '*',
          isLikeQuery?: boolean
        ) => Promise<ElectronToReactResponse<LocalTables<K>[] | null>>;
        update: <K extends TableName>(
          table: K,
          record: TablesUpdate[K]
        ) => Promise<ElectronToReactResponse<null>>;
        delete: <K extends TableName>(
          table: K,
          record: Partial<Tables[K]>
        ) => Promise<ElectronToReactResponse<null>>;
        query: <T>(
          query: string,
          params?: unknown[],
          justRun?: boolean
        ) => Promise<ElectronToReactResponse<T | null>>;
        batch: (
          queries: { sql: string; params?: unknown[]; justRun?: boolean }[]
        ) => Promise<ElectronToReactResponse<unknown[][]>>;
      };
      supabase: {
        sync: () => Promise<ElectronToReactResponse<void>>;
        syncTable: (
          tableName: TableName
        ) => Promise<ElectronToReactResponse<void>>;
        isSyncing: () => Promise<ElectronToReactResponse<boolean>>;
        restore: () => Promise<ElectronToReactResponse<RestoreReport>>;
        onRestoreProgress: (
          callback: (progress: RestoreProgress) => void
        ) => () => void;
        verifyBackup: () => Promise<
          ElectronToReactResponse<BackupVerifyReport>
        >;
        onVerifyProgress: (
          callback: (progress: BackupVerifyProgress) => void
        ) => () => void;
        getSyncInfo: () => Promise<
          ElectronToReactResponse<{
            syncInfo: {
              lastSyncTime: Date | null;
              nextSyncTime: Date | null;
              interval: number;
            } | null;
            isSyncEnabled: string;
            // What the backup banner should show; empty when all is well.
            problems: string[];
          }>
        >;
        onSyncStatus: (callback: (data: SyncStatusEvent) => void) => void;
      };
    };
  }
}
