import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import styles from '../dashboard.module.css';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Return a comparable value to make the column sortable. */
  sortValue?: (row: T) => string | number;
  /** Render this column as the row header (<th scope="row">). */
  rowHeader?: boolean;
  className?: string;
  align?: 'end';
}

interface DataTableProps<T> {
  caption: string;
  rows: T[];
  columns: Column<T>[];
  getRowId: (row: T) => string;
  pageSize?: number;
  empty?: ReactNode;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
}

const textCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * Accessible data table: real <table> semantics, sortable headers with
 * aria-sort, client-side pagination. Phase 2 can move sort/paging server-side
 * by passing pre-sorted pages in.
 */
export function DataTable<T>({ caption, rows, columns, getRowId, pageSize = 15, empty, initialSort }: DataTableProps<T>) {
  const [sort, setSort] = useState(initialSort ?? null);
  const [page, setPage] = useState(0);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : textCollator.compare(String(va), String(vb))) * factor;
    });
  }, [rows, columns, sort]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  const visible = sorted.slice(current * pageSize, current * pageSize + pageSize);

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  if (!rows.length && empty) return <>{empty}</>;

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      <div className={styles.tableWrap} tabIndex={0} role="region" aria-label={caption}>
        <table className={styles.table}>
          <caption className="visually-hidden">
            {caption}
            {sort ? `, sorted by ${columns.find((c) => c.key === sort.key)?.header} ${sort.dir === 'asc' ? 'ascending' : 'descending'}` : ''}
          </caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : c.sortValue ? 'none' : undefined}
                  style={c.align === 'end' ? { textAlign: 'right' } : undefined}
                >
                  {c.sortValue ? (
                    <button type="button" className={styles.sortButton} onClick={() => toggleSort(c.key)}>
                      {c.header}
                      <Icon name={sort?.key === c.key ? (sort.dir === 'asc' ? 'sortAsc' : 'sortDesc') : 'sort'} size={13} />
                    </button>
                  ) : c.header ? (
                    c.header
                  ) : (
                    <span className="visually-hidden">Actions</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={getRowId(row)}>
                {columns.map((c) =>
                  c.rowHeader ? (
                    <th key={c.key} scope="row" className={c.className}>
                      {c.render(row)}
                    </th>
                  ) : (
                    <td key={c.key} className={c.className} style={c.align === 'end' ? { textAlign: 'right' } : undefined}>
                      {c.render(row)}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pageCount > 1 && (
        <nav className={styles.pagination} aria-label={`${caption} pages`}>
          <span>
            Showing {current * pageSize + 1}–{Math.min(sorted.length, (current + 1) * pageSize)} of {sorted.length}
          </span>
          <div className={styles.pageButtons}>
            <Button look="app" variant="quiet" size="sm" icon="chevronLeft" disabled={current === 0} onClick={() => setPage(current - 1)}>
              Previous
            </Button>
            <Button look="app" variant="quiet" size="sm" iconAfter="chevronRight" disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)}>
              Next
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
