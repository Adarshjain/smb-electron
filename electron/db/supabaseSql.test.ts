// @vitest-environment node

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { TablesSQliteSchema } from '../../tableSchema';

// supabase.sql is what a new Supabase project is created from. It once fell
// behind the app (bill_items had no sort_order and the wrong key), which
// would only have shown when the backup had to be rebuilt.
const sql = fs.readFileSync(path.join(__dirname, 'supabase.sql'), 'utf8');

const LOCAL_ONLY = ['synced', 'deleted'];

function parseTables() {
  const tables: Record<string, { columns: string[]; primary: string[] }> = {};
  const createTable =
    /CREATE TABLE IF NOT EXISTS public\.(\w+)\s*\(([\s\S]*?)\n\);/g;
  for (const [, name, body] of sql.matchAll(createTable)) {
    const lines = body
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const primaryLine = lines.find((line) => line.startsWith('PRIMARY KEY'));
    tables[name] = {
      columns: lines
        .filter((line) => !/^(PRIMARY KEY|UNIQUE)\b/.test(line))
        .map((line) => line.split(/\s+/)[0].replace(/"/g, '')),
      primary: (/\(([^)]*)\)/.exec(primaryLine ?? '')?.[1] ?? '')
        .split(',')
        .map((column) => column.trim())
        .filter(Boolean),
    };
  }
  return tables;
}

describe('supabase.sql', () => {
  const remote = parseTables();

  it('creates every table the app backs up, and no others', () => {
    expect(Object.keys(remote).sort()).toEqual(
      Object.keys(TablesSQliteSchema).sort()
    );
  });

  it.each(Object.values(TablesSQliteSchema))(
    '$name has the columns the app uploads',
    ({ name, columns }) => {
      expect([...remote[name].columns].sort()).toEqual(
        Object.keys(columns)
          .filter((column) => !LOCAL_ONLY.includes(column))
          .sort()
      );
    }
  );

  it.each(Object.values(TablesSQliteSchema))(
    '$name has the key the app upserts and deletes by',
    ({ name, primary }) => {
      expect([...remote[name].primary].sort()).toEqual(
        primary.filter((column) => !LOCAL_ONLY.includes(column)).sort()
      );
    }
  );
});
