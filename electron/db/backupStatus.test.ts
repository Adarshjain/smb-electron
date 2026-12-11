// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  missingSupabaseSettings,
  readLastBackupTime,
  staleBackupMessage,
  STALE_AFTER_MS,
  STARTUP_GRACE_MS,
  writeLastBackupTime,
} from './backupStatus';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-status-'));
const file = path.join(dir, 'backup-state.json');

afterEach(() => {
  fs.rmSync(file, { force: true });
});

describe('last backup time', () => {
  it('reads back the time that was written', () => {
    const time = new Date('2026-12-01T10:15:00.000Z');
    writeLastBackupTime(file, time);
    expect(readLastBackupTime(file)).toEqual(time);
  });

  it('is null when the file is missing or unreadable', () => {
    expect(readLastBackupTime(file)).toBeNull();
    fs.writeFileSync(file, 'not json');
    expect(readLastBackupTime(file)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ lastSuccess: 'yesterday' }));
    expect(readLastBackupTime(file)).toBeNull();
  });
});

describe('missingSupabaseSettings', () => {
  it('names the settings that are absent or blank', () => {
    expect(missingSupabaseSettings({ SUPABASE_URL: 'https://x' })).toEqual([
      'SUPABASE_KEY',
    ]);
    expect(
      missingSupabaseSettings({ SUPABASE_URL: ' ', SUPABASE_KEY: 'k' })
    ).toEqual(['SUPABASE_URL']);
    expect(
      missingSupabaseSettings({ SUPABASE_URL: 'https://x', SUPABASE_KEY: 'k' })
    ).toEqual([]);
  });
});

describe('staleBackupMessage', () => {
  const launchedAt = Date.parse('2026-12-05T04:00:00.000Z');
  const afterGrace = launchedAt + STARTUP_GRACE_MS;

  it('says nothing just after launch, however old the last backup is', () => {
    expect(
      staleBackupMessage({
        now: afterGrace - 1,
        launchedAt,
        lastSuccess: new Date('2026-12-01T10:15:00.000Z'),
      })
    ).toBeNull();
  });

  it('says nothing when a backup finished recently', () => {
    const now = afterGrace + STALE_AFTER_MS;
    expect(
      staleBackupMessage({
        now,
        launchedAt,
        lastSuccess: new Date(now - STALE_AFTER_MS + 1),
      })
    ).toBeNull();
  });

  it('reports a last backup that is too old', () => {
    const now = afterGrace + STALE_AFTER_MS;
    expect(
      staleBackupMessage({
        now,
        launchedAt,
        lastSuccess: new Date(now - STALE_AFTER_MS),
      })
    ).toMatch(/^No backup has finished since /);
  });

  it('reports that no backup has ever finished', () => {
    expect(
      staleBackupMessage({ now: afterGrace, launchedAt, lastSuccess: null })
    ).toBe('No finished backup is recorded on this computer.');
  });
});
