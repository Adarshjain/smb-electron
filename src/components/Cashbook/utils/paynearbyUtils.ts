import { errorToast } from '@/lib/myUtils.tsx';
import { query } from '@/hooks/dbUtil.ts';
import type { LocalTables } from '../../../../tables';
import { upsertDualEntry } from '@/components/Cashbook/utils/cashbookUtils.ts';

// What the PayNearby browser extension copies to the clipboard for one day.
// comission and bonus are the full amounts (before the 2% the portal holds
// back), and tdsTotal is that 2%.
interface PaynearbyData {
  source: string;
  bonus: number;
  charges: number;
  comission: number;
  principal: number;
  tdsTotal: number;
}

// Account codes, still to be filled in. While any of them is 0, Load PayNearby
// stops with a message and saves nothing.
const PAYNEARBY_CODES = {
  main: 85,
  customer: 89,
  comission: 88,
  bonus: 86,
  charges: 87,
  tds: 90,
};
const CASH_CODE = 14;

const updateEntry = async (
  paynearbyEntries: LocalTables<'daily_entries'>[] | null,
  date: string,
  company: string,
  mainCode: number,
  subCode: number,
  total: number,
  isDebit: boolean
) => {
  const existingEntry = paynearbyEntries?.find(
    (entry) => entry.main_code === mainCode && entry.sub_code === subCode
  );

  await upsertDualEntry({
    existingEntry,
    total,
    date,
    company,
    creditAmount: isDebit ? 0 : (total ?? 0),
    debitAmount: isDebit ? (total ?? 0) : 0,
    mainAccountCode: mainCode,
    subAccountCode: subCode,
    description: '',
  });
};

export const loadPaynearby = async (company: string, date: string) => {
  try {
    if (Object.values(PAYNEARBY_CODES).some((code) => !code)) {
      throw Error('PayNearby account codes are not set yet');
    }
    const { source, bonus, charges, principal, tdsTotal, comission } =
      JSON.parse(await navigator.clipboard.readText()) as PaynearbyData;
    if (
      source !== 'paynearby' ||
      isNaN(bonus) ||
      isNaN(charges) ||
      isNaN(principal) ||
      isNaN(tdsTotal) ||
      isNaN(comission)
    ) {
      throw Error('Invalid data format');
    }
    const paynearbyEntries = await query<LocalTables<'daily_entries'>[]>(
      `SELECT *
       FROM daily_entries de
       WHERE de.company = ?
         AND de.date = ?
         AND de.deleted IS NULL
         AND EXISTS (SELECT 1
                     FROM account_head ah
                     WHERE ah.code = de.sub_code
                       AND ah.company = de.company
                       AND ah.name LIKE 'PAYNEARBY %')`,
      [company, date]
    );
    const entriesMapping: {
      mainCode: number;
      subCode: number;
      total: number;
      isDebit: boolean;
    }[] = [
      {
        mainCode: PAYNEARBY_CODES.main,
        subCode: PAYNEARBY_CODES.customer,
        total: principal,
        isDebit: true,
      },
      {
        mainCode: PAYNEARBY_CODES.main,
        subCode: PAYNEARBY_CODES.comission,
        total: comission,
        isDebit: true,
      },
      {
        mainCode: PAYNEARBY_CODES.main,
        subCode: PAYNEARBY_CODES.bonus,
        total: bonus,
        isDebit: true,
      },
      {
        mainCode: PAYNEARBY_CODES.main,
        subCode: PAYNEARBY_CODES.charges,
        total: charges,
        isDebit: false,
      },
      {
        mainCode: PAYNEARBY_CODES.main,
        subCode: PAYNEARBY_CODES.tds,
        total: tdsTotal,
        isDebit: false,
      },
      {
        mainCode: CASH_CODE,
        subCode: PAYNEARBY_CODES.customer,
        total: principal,
        isDebit: false,
      },
    ];
    for (const entry of entriesMapping) {
      await updateEntry(
        paynearbyEntries,
        date,
        company,
        entry.mainCode,
        entry.subCode,
        entry.total,
        entry.isDebit
      );
    }
  } catch (err) {
    errorToast(err);
    return null;
  }
};
