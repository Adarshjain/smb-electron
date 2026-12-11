import dotenv from 'dotenv';
import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron';
import path from 'path';
import { closeDatabase, initDatabase } from './db/database';
import { SyncManager } from './db/SyncManager';
import {
  create,
  createDailyEntries,
  updateDailyEntry,
  deleteDailyEntry,
  deleteRecord,
  executeBatch,
  executeSql,
  migrateSchema,
  read,
  releaseLoan,
  tables,
  unreleaseLoan,
  saveLoan,
  deleteLoan,
  renameArea,
  update,
} from './db/localDB';
import type { DailyEntryPair } from './db/localDB';
import type {
  LocalTables,
  TableName,
  Tables,
  TablesDelete,
  TablesUpdate,
} from '../tables';
import type {
  BackupVerifyReport,
  ElectronToReactResponse,
  LoanKey,
  RestoreReport,
  SaveLoanInput,
  SyncStatusEvent,
} from '../shared-types';
import { verifyBackup } from './db/verifyBackup';
import { restoreFromSupabase } from './db/restore';
import {
  missingSupabaseSettings,
  readLastBackupTime,
  staleBackupMessage,
  writeLastBackupTime,
} from './db/backupStatus';
import fs from 'fs';

// Load environment variables from the correct location
const loadEnvFile = () => {
  let envPath: string;

  if (process.env.VITE_DEV_SERVER_URL) {
    // Development mode: .env is in the project root
    envPath = path.join(process.cwd(), '.env');
  } else {
    // Production mode: .env is in resources folder
    envPath = path.join(process.resourcesPath, '.env');
  }

  // Check if .env file exists before loading
  if (fs.existsSync(envPath)) {
    console.log(`✅ Loading .env from: ${envPath}`);
    dotenv.config({ path: envPath });
    console.log('✅ Environment variables loaded successfully');
  } else {
    console.warn(`⚠️ .env file not found at: ${envPath}`);
  }
};

// Load environment variables immediately
loadEnvFile();

type IpcMainInvokeEvent = Electron.IpcMainInvokeEvent;

let win: BrowserWindow | null = null;
let syncManager: SyncManager | null;
// Set while the backup is starting or has started; cleared when starting
// fails so it can be tried again.
let syncStartup: Promise<SyncManager> | null = null;
let syncStartupError: string | null = null;
let savedBackupTime: number | null = null;
const launchedAt = Date.now();

const backupStateFile = () =>
  path.join(app.getPath('userData'), 'backup-state.json');

// Env values are strings, so a plain truthiness check treated
// SYNC_TO_SUPABASE=false as enabled.
const isSyncEnabled = () =>
  ['true', '1', 'yes'].includes(
    (process.env.SYNC_TO_SUPABASE ?? '').trim().toLowerCase()
  );

export type { ElectronToReactResponse };

const getIconPath = () => {
  // For BrowserWindow, always use PNG as it's most compatible
  // .icns and .ico are for app packaging only
  const iconName = 'logo.png';

  // In development, icons are in electron/build
  // In production, they'll be in the resources folder
  let iconPath;
  if (process.env.VITE_DEV_SERVER_URL) {
    iconPath = path.join(process.cwd(), 'electron', 'build', iconName);
  } else {
    iconPath = path.join(process.resourcesPath, 'electron', 'build', iconName);
  }
  return iconPath;
};

const createWindow = () => {
  const iconPath = getIconPath();
  // Start at the full work area so maximizing on show doesn't trigger a
  // second resize and layout.
  const { workArea } = screen.getPrimaryDisplay();

  win = new BrowserWindow({
    title: 'Sri Mahaveer Bankers',
    autoHideMenuBar: true,
    show: false,
    ...workArea,
    // Matches the splash in index.html and the default tab bar colour, so
    // there's no white flash while the renderer loads.
    backgroundColor: '#dbeafe',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false,
      allowRunningInsecureContent: false,
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
      enableWebSQL: false,
      v8CacheOptions: 'bypassHeatCheck',
    },
    icon: iconPath,
  });

  win.once('ready-to-show', () => {
    // maximize() also shows the window
    win?.maximize();
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
    win.webContents.openDevTools();
  } else {
    const prodIndex = path.join(app.getAppPath(), 'dist', 'index.html');
    void win.loadFile(prodIndex);
  }

  win.on('closed', () => {
    win = null;
  });
};

// Everything the backup banner should show: why the backup could not start,
// which tables failed last time, and whether a backup is overdue.
const backupProblems = (): string[] => {
  if (!isSyncEnabled()) return [];
  if (!syncManager) return syncStartupError ? [syncStartupError] : [];
  const stale = staleBackupMessage({
    now: Date.now(),
    launchedAt,
    lastSuccess: syncManager.getSyncInfo().lastSyncTime,
  });
  return stale ? [...syncManager.errors, stale] : syncManager.errors;
};

const sendBackupEnded = () => {
  const event: SyncStatusEvent = {
    state: 'ended',
    lastSync: Date.now(),
    errors: backupProblems(),
  };
  win?.webContents.send('sync-status', event);
};

const initSupabase = async (): Promise<SyncManager> => {
  const missing = missingSupabaseSettings(process.env);
  if (missing.length) {
    throw new Error(
      `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing from the app's .env file`
    );
  }
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(
    process.env.SUPABASE_URL ?? '',
    process.env.SUPABASE_KEY ?? ''
  );
  const intervalMs = 30 * 60 * 1000; // 30 minutes
  const lastSyncTime = readLastBackupTime(backupStateFile());
  savedBackupTime = lastSyncTime?.getTime() ?? null;
  const manager = SyncManager.getInstance({
    supabase,
    tables,
    interval: intervalMs,
    lastSyncTime,
    onBackupStart: () => {
      const event: SyncStatusEvent = { state: 'started' };
      win?.webContents.send('sync-status', event);
    },
    onBackupEnd: () => {
      // Only a full backup moves lastSyncTime, so a single-table backup
      // doesn't count as one.
      const last = manager.getSyncInfo().lastSyncTime;
      if (last && last.getTime() !== savedBackupTime) {
        savedBackupTime = last.getTime();
        try {
          writeLastBackupTime(backupStateFile(), last);
        } catch (error) {
          console.error('Could not save the time of the last backup:', error);
        }
      }
      sendBackupEnded();
    },
  });
  syncManager = manager;
  manager.nextSyncTime = new Date(Date.now() + intervalMs);
  // Right away rather than at the first backup, so entries made in the first
  // 30 seconds can't reuse a sort_order either.
  manager.refreshSortOrderFloor().catch((error: unknown) => {
    console.error('Could not read the highest sort_order on Supabase:', error);
  });
  setTimeout(() => void manager.start(), 30000);
  return manager;
};

// Starts the backup once. A failure to start used to reach only the console,
// so the app looked backed up when it was not; now it goes on the banner, and
// Back Up tries to start it again.
const startSync = (): Promise<SyncManager> => {
  syncStartup ??= initSupabase().then(
    (manager) => {
      syncStartupError = null;
      return manager;
    },
    (error: unknown) => {
      syncStartup = null;
      syncStartupError = `Backup could not start: ${
        error instanceof Error ? error.message : String(error)
      }`;
      console.error('Failed to initialise Supabase sync:', error);
      sendBackupEnded();
      throw new Error(syncStartupError);
    }
  );
  return syncStartup;
};

const readySyncManager = (): Promise<SyncManager> => {
  if (!isSyncEnabled()) {
    throw new Error(
      "Backup is turned off on this computer (SYNC_TO_SUPABASE is not true in the app's .env file)"
    );
  }
  return startSync();
};

// Set app name before app is ready (important for macOS)
app.name = 'Sri Mahaveer Bankers';

// Only one instance may run: a second one would write to the same SQLite
// database and stall on Chromium's storage locks. A second launch focuses
// the existing window and quits before touching the database.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

// Allow local file URLs to load other local file resources in production
app.commandLine.appendSwitch('allow-file-access-from-files');

// Enable hardware acceleration
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder');

app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');

app.commandLine.appendSwitch(
  'disable-features',
  'IsolateOrigins,site-per-process'
);

void app.whenReady().then(() => {
  if (!isPrimaryInstance) return;

  if (process.platform === 'darwin' && app.dock) {
    // setIcon throws if the file is missing; that must not stop startup
    try {
      app.dock.setIcon(getIconPath());
    } catch (error) {
      console.warn('Could not set dock icon:', error);
    }
  }
  initDatabase();
  migrateSchema();
  createWindow();

  // Heavier, non-essential modules are loaded once the window is up so they
  // don't delay it appearing.
  setTimeout(() => {
    // A failure is recorded by startSync for the banner.
    if (isSyncEnabled()) startSync().catch(() => undefined);
  }, 1500);
});

app.on('window-all-closed', () => {
  closeDatabase();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  closeDatabase();
});

// IPC Handlers

// Testing
ipcMain.handle(
  'init-seed',
  async (): Promise<ElectronToReactResponse<void>> => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Access Database Files', extensions: ['mdb'] }],
      });

      if (!result.canceled) {
        const filePath = result.filePaths[0];
        if (!filePath.endsWith('.mdb')) {
          throw Error('Invalid File');
        }
        // Loaded on demand: mdb-reader is only needed for this rare action
        const { initAllSeedData } = await import('./seed');
        initAllSeedData(filePath);
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'get-sync-info',
  (): ElectronToReactResponse<{
    syncInfo: {
      lastSyncTime: Date | null;
      nextSyncTime: Date | null;
      interval: number;
    } | null;
    isSyncEnabled: string;
    problems: string[];
  }> => {
    try {
      const syncInfo = syncManager?.getSyncInfo() ?? null;
      return {
        success: true,
        data: {
          isSyncEnabled: String(isSyncEnabled()),
          syncInfo: syncInfo,
          problems: backupProblems(),
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

// Sync
ipcMain.handle('sync-now', async (): Promise<ElectronToReactResponse<void>> => {
  try {
    const manager = await readySyncManager();
    // pushAll returns quietly when a backup, restore or check holds the
    // lock, which would be reported here as a finished backup.
    if (manager.isRunning) {
      throw new Error('A backup is running. Try again once it finishes.');
    }
    await manager.pushAll();
    return { success: true };
  } catch (error: unknown) {
    return {
      success: false,
      error: (error as Error).message,
      stack: error instanceof Error ? error.stack : undefined,
    };
  }
});

ipcMain.handle(
  'sync-table-now',
  async (
    _event: IpcMainInvokeEvent,
    tableName: TableName
  ): Promise<ElectronToReactResponse<void>> => {
    try {
      const manager = await readySyncManager();
      await manager.pushTable(tableName);
      return { success: true };
    } catch (error: unknown) {
      return {
        success: false,
        error: (error as Error).message,
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle('is-syncing-now', (): ElectronToReactResponse<boolean> => {
  try {
    return { success: true, data: syncManager?.isRunning ?? false };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    };
  }
});

ipcMain.handle(
  'restore-from-supabase',
  async (
    event: IpcMainInvokeEvent
  ): Promise<ElectronToReactResponse<RestoreReport>> => {
    try {
      if (!syncManager) {
        throw new Error(
          'Supabase sync is not set up on this machine, or has not started yet'
        );
      }
      const manager = syncManager;
      return {
        success: true,
        data: await manager.withSyncPaused(() =>
          restoreFromSupabase(manager.client, tables, (progress) =>
            event.sender.send('restore-progress', progress)
          )
        ),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'verify-backup',
  async (
    event: IpcMainInvokeEvent
  ): Promise<ElectronToReactResponse<BackupVerifyReport>> => {
    try {
      if (!syncManager) {
        throw new Error('Supabase sync is not enabled on this machine');
      }
      if (syncManager.isRunning) {
        throw new Error('A backup is running. Try again once it finishes.');
      }
      const manager = syncManager;
      return {
        success: true,
        data: await verifyBackup(
          { client: manager.client, pushAll: () => manager.pushAll() },
          tables,
          (progress) => event.sender.send('verify-backup-progress', progress)
        ),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:create',
  <K extends TableName>(
    _event: IpcMainInvokeEvent,
    table: K,
    record: LocalTables<K>
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: create(table, record) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:read',
  <K extends TableName>(
    _event: IpcMainInvokeEvent,
    table: K,
    conditions: Partial<LocalTables<K>>,
    fields: keyof LocalTables<K> | '*' = '*',
    isLikeQuery?: boolean
  ): ElectronToReactResponse<LocalTables<K>[] | null> => {
    try {
      return {
        success: true,
        data: read(table, conditions, fields, isLikeQuery),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:update',
  <K extends TableName>(
    _event: IpcMainInvokeEvent,
    table: K,
    record: TablesUpdate[K]
  ): ElectronToReactResponse<null> => {
    try {
      const result = update(table, record);
      return { success: true, data: result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:delete',
  <K extends TableName>(
    _event: IpcMainInvokeEvent,
    table: K,
    record: TablesDelete[K]
  ): ElectronToReactResponse<null> => {
    try {
      deleteRecord(table, record);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:query',
  (
    _event: IpcMainInvokeEvent,
    query: string,
    params?: unknown[],
    justRun = false
  ): ElectronToReactResponse<unknown> => {
    try {
      return {
        success: true,
        data: executeSql(query, params, justRun as boolean),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:create-daily-entries',
  (
    _event: IpcMainInvokeEvent,
    date: string,
    company: string,
    pairs: DailyEntryPair[]
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: createDailyEntries(date, company, pairs) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:delete-daily-entry',
  (
    _event: IpcMainInvokeEvent,
    date: string,
    company: string,
    sort_order: number,
    main_code: number,
    sub_code: number
  ): ElectronToReactResponse<null> => {
    try {
      return {
        success: true,
        data: deleteDailyEntry(date, company, sort_order, main_code, sub_code),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:update-daily-entry',
  (
    _event: IpcMainInvokeEvent,
    date: string,
    company: string,
    sort_order: number,
    old_sub_code: number,
    pair: DailyEntryPair
  ): ElectronToReactResponse<null> => {
    try {
      return {
        success: true,
        data: updateDailyEntry(date, company, sort_order, old_sub_code, pair),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:release-loan',
  (
    _event: IpcMainInvokeEvent,
    release: Tables['releases']
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: releaseLoan(release) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:unrelease-loan',
  (
    _event: IpcMainInvokeEvent,
    serial: string,
    loan_no: number
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: unreleaseLoan(serial, loan_no) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:rename-area',
  (
    _event: IpcMainInvokeEvent,
    oldName: string,
    newName: string
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: renameArea(oldName, newName) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:save-loan',
  (
    _event: IpcMainInvokeEvent,
    input: SaveLoanInput
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: saveLoan(input) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

ipcMain.handle(
  'db:delete-loan',
  (
    _event: IpcMainInvokeEvent,
    loan: LoanKey
  ): ElectronToReactResponse<null> => {
    try {
      return { success: true, data: deleteLoan(loan) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);

// Batch query handler - execute multiple queries in a single IPC call
ipcMain.handle(
  'db:batch',
  (
    _event: IpcMainInvokeEvent,
    queries: { sql: string; params?: unknown[]; justRun?: boolean }[]
  ): ElectronToReactResponse<unknown[][]> => {
    try {
      return {
        success: true,
        data: executeBatch(queries),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      };
    }
  }
);
