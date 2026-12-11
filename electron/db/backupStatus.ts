import fs from 'fs';

// The timer backs up every 30 minutes, so this many hours without a finished
// backup means several were missed.
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;
// The first backup starts 30 seconds after launch; give it time to finish
// before saying anything.
export const STARTUP_GRACE_MS = 10 * 60 * 1000;

// The time of the last finished backup is kept in a small file so it survives
// a restart: in memory alone, nothing could tell that the last one was days ago.
export function readLastBackupTime(file: string): Date | null {
  try {
    const { lastSuccess } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      lastSuccess?: unknown;
    };
    if (typeof lastSuccess !== 'string') return null;
    const time = new Date(lastSuccess);
    return Number.isNaN(time.getTime()) ? null : time;
  } catch {
    return null;
  }
}

export function writeLastBackupTime(file: string, time: Date) {
  fs.writeFileSync(file, JSON.stringify({ lastSuccess: time.toISOString() }));
}

export function missingSupabaseSettings(
  env: Record<string, string | undefined>
): string[] {
  return ['SUPABASE_URL', 'SUPABASE_KEY'].filter((key) => !env[key]?.trim());
}

// A line for the backup banner when the app has been open a while and no
// backup has finished recently, whatever the reason.
export function staleBackupMessage({
  now,
  launchedAt,
  lastSuccess,
}: {
  now: number;
  launchedAt: number;
  lastSuccess: Date | null;
}): string | null {
  if (now - launchedAt < STARTUP_GRACE_MS) return null;
  if (!lastSuccess) return 'No finished backup is recorded on this computer.';
  if (now - lastSuccess.getTime() < STALE_AFTER_MS) return null;
  const when = lastSuccess.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return `No backup has finished since ${when}.`;
}
