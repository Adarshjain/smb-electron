import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CellKeyboardEvent,
  CellKeyDownArgs,
  Column,
  DataGridHandle,
} from 'react-data-grid';
import { DataGrid } from 'react-data-grid';
import 'react-data-grid/lib/styles.css';
import {
  errorToast,
  formatCurrency,
  getAccountById,
  successToast,
} from '@/lib/myUtils.tsx';
import type { CashbookRow, CashbookSpreadSheetProps } from './types';
import {
  BEING_REDEEMED_LOAN_INTEREST,
  calculateBalance,
  createBalanceRow,
  createEmptyRow,
  fetchDeletedRecords,
  fetchModifiedEntries,
  isFullyEmpty,
  isRowEmpty,
  isSpecialRow,
  LOAN_AMOUNT,
  REDEMPTION_AMOUNT,
  saveCashbookChanges,
  SORT_ORDER,
  validateRows,
} from './utils/cashbookUtils';
import { createAutoCompleteEditor } from './editors/AutoCompleteEditor';
import { NumberEditor } from './editors/NumberEditor';
import { StringEditor } from './editors/StringEditor';
import { Button } from '@/components/ui/button.tsx';
import { useCompany } from '@/context/CompanyProvider.tsx';
import { loadRapipay } from '@/components/Cashbook/utils/rapipayUtils.ts';
import { loadPaynearby } from '@/components/Cashbook/utils/paynearbyUtils.ts';
import { cn } from '@/lib/utils.ts';

const EMPTY_ROW_START = -3;

export default function CashbookSpreadSheet({
  entries,
  openingBalance,
  accountHeads,
  currentAccountHead,
  onLoadToday,
  date,
  refreshEntries,
}: CashbookSpreadSheetProps) {
  const { company, companyColor } = useCompany();
  const [rows, setRows] = useState<CashbookRow[]>([]);
  const accountHeadsRef = useRef(accountHeads);
  accountHeadsRef.current = accountHeads;
  const nextEmptyRowSortOrderRef = useRef(EMPTY_ROW_START);
  const gridRef = useRef<DataGridHandle>(null);

  const selectNextColumn = useCallback((rowIdx: number) => {
    // Move to second column (description) after account selection
    gridRef.current?.selectCell({ rowIdx, idx: 1 });
  }, []);

  const AutoCompleteEditor = useMemo(
    () => createAutoCompleteEditor(accountHeadsRef, selectNextColumn),
    [selectNextColumn]
  );

  const isRowEditable = useCallback(
    (row: CashbookRow) => !isSpecialRow(row.sort_order),
    []
  );

  const columns = useMemo<Column<CashbookRow>[]>(
    () => [
      {
        key: 'accountHead',
        name: 'Account',
        width: 360,
        resizable: true,
        editable: isRowEditable,
        renderEditCell: AutoCompleteEditor,
        renderCell: ({ row }) => (
          <div className="truncate px-1 select-text">
            {typeof row.accountHead === 'string'
              ? row.accountHead
              : (row.accountHead?.name ?? '')}
          </div>
        ),
      },
      {
        key: 'description',
        name: 'Description',
        width: 360,
        resizable: true,
        editable: isRowEditable,
        renderEditCell: StringEditor,
        renderCell: ({ row }) => (
          <div className="truncate px-1 select-text">{row.description}</div>
        ),
      },
      {
        key: 'credit',
        name: 'Credit',
        width: 130,
        resizable: true,
        editable: isRowEditable,
        renderEditCell: NumberEditor,
        renderCell: ({ row }) => (
          <div className="text-right pr-2 select-text">
            {row.credit
              ? formatCurrency(row.credit, true)
              : isSpecialRow(row.sort_order)
                ? 0
                : null}
          </div>
        ),
      },
      {
        key: 'debit',
        name: 'Debit',
        width: 130,
        resizable: true,
        editable: isRowEditable,
        renderEditCell: NumberEditor,
        renderCell: ({ row }) => (
          <div className="text-right pr-2 select-text">
            {row.debit ? formatCurrency(row.debit, true) : null}
          </div>
        ),
      },
      // {
      //   key: 'sort_order',
      //   name: 'Debit',
      //   width: 130,
      //   resizable: true,
      //   renderCell: ({ row }) => (
      //     <div className="text-right pr-2 select-text">{row.sort_order}</div>
      //   ),
      // },
    ],
    [AutoCompleteEditor, isRowEditable]
  );

  useEffect(() => {
    // Reset empty row counter when props change
    nextEmptyRowSortOrderRef.current = EMPTY_ROW_START;

    const sortedEntries = [...entries].sort(
      (a, b) => a.sort_order - b.sort_order
    );

    const dataRows: CashbookRow[] = sortedEntries.map((entry) => ({
      accountHead: getAccountById(accountHeads, entry.sub_code),
      description: entry.description,
      credit: entry.credit,
      debit: entry.debit,
      sort_order: entry.sort_order,
    }));

    const pinnedPrefixes = [
      LOAN_AMOUNT,
      REDEMPTION_AMOUNT,
      BEING_REDEEMED_LOAN_INTEREST,
    ];
    const descStartsWith = (description: string | null, prefix: string) =>
      description?.toLowerCase().startsWith(prefix.toLowerCase()) ?? false;

    const pinnedRows: CashbookRow[] = [];
    for (const prefix of pinnedPrefixes) {
      const match = dataRows.find((r) => descStartsWith(r.description, prefix));
      if (match) pinnedRows.push(match);
    }
    const restRows = dataRows.filter((r) => !pinnedRows.includes(r));

    const closingBalance = calculateBalance(dataRows, openingBalance);

    const emptyRowSortOrder = nextEmptyRowSortOrderRef.current--;

    setRows([
      createBalanceRow(
        'Opening Balance',
        SORT_ORDER.OPENING_BALANCE,
        openingBalance
      ),
      ...pinnedRows,
      ...restRows,
      createEmptyRow(emptyRowSortOrder),
      createBalanceRow(
        'Closing Balance',
        SORT_ORDER.CLOSING_BALANCE,
        closingBalance
      ),
    ]);
  }, [accountHeads, entries, openingBalance]);

  const handleRowsChange = useCallback(
    (newRows: CashbookRow[]) => {
      const dataRows = newRows.filter((r) => !isSpecialRow(r.sort_order));
      const hasEmptyRow = dataRows.some(isRowEmpty);
      const filledRows = dataRows.filter((r) => !isRowEmpty(r));
      const closingBalance = calculateBalance(filledRows, openingBalance);

      let updatedRows = newRows.map((row) =>
        row.sort_order === SORT_ORDER.CLOSING_BALANCE
          ? {
              ...row,
              credit: closingBalance >= 0 ? closingBalance : null,
              debit: closingBalance < 0 ? closingBalance : null,
            }
          : row
      );

      if (!hasEmptyRow) {
        const closingIdx = updatedRows.findIndex(
          (r) => r.sort_order === SORT_ORDER.CLOSING_BALANCE
        );
        const emptyRowSortOrder = nextEmptyRowSortOrderRef.current--;
        updatedRows = [
          ...updatedRows.slice(0, closingIdx),
          createEmptyRow(emptyRowSortOrder),
          ...updatedRows.slice(closingIdx),
        ];
      }

      setRows(updatedRows);
    },
    [openingBalance]
  );

  const handleCellKeyDown = useCallback(
    (args: CellKeyDownArgs<CashbookRow>, event: CellKeyboardEvent) => {
      const { row, column, rowIdx } = args;

      // Handle Enter key to move to next cell (only in SELECT mode)
      if (event.key === 'Enter' && args.mode === 'SELECT') {
        event.preventGridDefault();

        const columnKeys = columns.map((col) => col.key);
        const currentColIdx = columnKeys.indexOf(column.key);
        const lastColIdx = columnKeys.length - 1;

        if (currentColIdx < lastColIdx) {
          // Move to next column in same row
          args.selectCell({ rowIdx, idx: currentColIdx + 1 });
        } else {
          // Move to first column of next row
          const nextRowIdx = rowIdx + 1;
          if (nextRowIdx < rows.length) {
            args.selectCell({ rowIdx: nextRowIdx, idx: 0 });
          }
        }
        return;
      }

      // Handle Delete key
      if (event.key !== 'Delete') {
        return;
      }
      if (isSpecialRow(row.sort_order)) return;
      event.preventDefault();
      setRows((currentRows) => {
        const newRows = currentRows.filter(
          (r) => r.sort_order !== row.sort_order
        );
        const dataRows = newRows.filter((r) => !isSpecialRow(r.sort_order));
        const hasEmptyRow = dataRows.some(isRowEmpty);
        const filledRows = dataRows.filter((r) => !isRowEmpty(r));
        const closingBalance = calculateBalance(filledRows, openingBalance);

        let updatedRows = newRows.map((r) =>
          r.sort_order === SORT_ORDER.CLOSING_BALANCE
            ? {
                ...r,
                credit: closingBalance >= 0 ? closingBalance : null,
                debit: closingBalance < 0 ? closingBalance : null,
              }
            : r
        );

        // Ensure there's always an empty row
        if (!hasEmptyRow) {
          const closingIdx = updatedRows.findIndex(
            (r) => r.sort_order === SORT_ORDER.CLOSING_BALANCE
          );
          const emptyRowSortOrder = nextEmptyRowSortOrderRef.current--;
          updatedRows = [
            ...updatedRows.slice(0, closingIdx),
            createEmptyRow(emptyRowSortOrder),
            ...updatedRows.slice(closingIdx),
          ];
        }

        return updatedRows;
      });
    },
    [columns, openingBalance, rows.length]
  );

  const onUpdate = async () => {
    if (!validateRows(rows) || !company || currentAccountHead == null) {
      return;
    }
    const newEntries = rows.filter(
      (row) => row.sort_order < -2 && !isFullyEmpty(row)
    );
    const oldEntries = rows.filter((row) => row.sort_order > 0);
    const deletedEntries = fetchDeletedRecords(entries, oldEntries);
    const modifiedRows = fetchModifiedEntries(entries, oldEntries);

    // Saved together or not at all. On failure the rows stay on screen as
    // typed, so they can be corrected and saved again without duplicates.
    try {
      await saveCashbookChanges(
        newEntries,
        modifiedRows,
        deletedEntries,
        currentAccountHead,
        date,
        company.name
      );
    } catch (e) {
      errorToast(e);
      return;
    }
    successToast('Updated!');
    await refreshEntries();
  };

  return (
    <>
      <DataGrid
        ref={gridRef}
        columns={columns}
        rows={rows}
        onRowsChange={handleRowsChange}
        onCellKeyDown={handleCellKeyDown}
        rowKeyGetter={(row) => {
          if (!row.accountHead || typeof row.accountHead === 'string')
            return row.sort_order;
          return `${row.accountHead.code}-${row.sort_order}`;
        }}
        className="rdg-light !bg-transparent m-3 w-[min-content]"
        style={{ fontSize: '14px' }}
        rowHeight={42}
        headerRowHeight={35}
      />
      <div
        className={cn(
          'flex justify-center gap-12 fixed bottom-0 left-0 right-0 py-3 border-t border-gray-200',
          companyColor === 'yellow' ? 'bg-yellow-100' : 'bg-blue-100'
        )}
      >
        {currentAccountHead?.name === 'CASH' ? (
          <Button
            className="border-black"
            variant="outline"
            onClick={() => void onLoadToday()}
          >
            Load Today's Entries
          </Button>
        ) : null}
        {currentAccountHead?.name === 'RAPIPAY' &&
        company?.name === 'Mahaveer Bankers' ? (
          <Button
            className="border-black"
            variant="outline"
            onClick={() => {
              (async () => {
                await loadRapipay(company?.name ?? '', date);
                await refreshEntries();
              })().catch(errorToast);
            }}
          >
            Load Rapipay
          </Button>
        ) : null}
        {currentAccountHead?.name.toUpperCase() === 'PAYNEARBY' &&
        company?.name === 'Mahaveer Bankers' ? (
          <Button
            className="border-black"
            variant="outline"
            onClick={() => {
              (async () => {
                await loadPaynearby(company?.name ?? '', date);
                await refreshEntries();
              })().catch(errorToast);
            }}
          >
            Load PayNearby
          </Button>
        ) : null}
        <Button
          className="border-black"
          onClick={() => setTimeout(onUpdate, 10)}
        >
          Update
        </Button>
      </div>
    </>
  );
}
