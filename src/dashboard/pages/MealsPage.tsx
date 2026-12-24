import { useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useWeddingActions } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { dashboardService, guestService, mealService } from '@/services';
import type { GuestRow, MealSummary } from '@/types';
import { Icon } from '@/components/ui/Icon';
import { GuestMealDialog } from '../meals/GuestMealDialog';
import { MenuOptionsCard } from '../meals/MenuOptionsCard';
import mealStyles from '../meals/meals.module.css';
import { FilterSelect, SearchInput } from '../components/Toolbar';
import { DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { StatCard } from '../components/StatCard';
import styles from '../dashboard.module.css';

type DietaryRow = MealSummary['dietary'][number];

export default function MealsPage() {
  // Summary, menu options and guest rows load together, so every count on the
  // page comes from the same moment. Counts are derived from RSVPs, never edited.
  const state = useAsync(async () => {
    const [summary, options, rows] = await Promise.all([dashboardService.getMealSummary(), mealService.listMealOptions(), guestService.listGuestRows()]);
    return { summary, options, rows };
  });
  const { refresh } = useWeddingActions();
  const reloadAll = () => {
    void state.reload();
    // The guest site and RSVP form read the menu from the wedding record.
    void refresh();
  };
  return (
    <div className={styles.page}>
      <PageHeader title="Meals" intro="Manage the menu guests choose from. Counts are calculated from attending guests’ RSVPs, so they update as replies come in. Share these with the caterer." />
      <AsyncBoundary state={state} reload={state.reload} label="Loading meal counts…">
        {({ summary: m, options, rows }) => {
          const total = m.totals.reduce((n, t) => n + t.count, 0);
          const max = Math.max(1, ...m.byOption.map((o) => o.count));
          return (
            <>
              <div className={styles.statGrid}>
                <StatCard label="Meals selected" value={total} icon="utensils" />
                {m.totals.map((t) => (
                  <StatCard key={t.category} label={t.label} value={t.count} />
                ))}
                <StatCard label="Missing selections" value={m.missingSelections} icon="alert" hint="Attending guests without a meal" />
              </div>

              <MenuOptionsCard options={options} onChanged={reloadAll} />

              <div className={styles.grid2}>
                <section className={styles.card} aria-labelledby="by-option">
                  <div className={styles.cardHeader}>
                    <h2 id="by-option" className={styles.cardTitle}>
                      By menu option
                    </h2>
                  </div>
                  {m.byOption.length ? (
                    <ul className={styles.list}>
                      {m.byOption.map((o) => (
                        <li key={o.optionId} className={styles.listItem} style={{ display: 'grid', gap: '0.35rem' }}>
                          <span style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}>
                            <span className={styles.cellPrimary}>
                              {o.label}
                              {!o.active && <span className={mealStyles.tagMuted} style={{ marginLeft: '0.5rem' }}>Hidden from guests</span>}
                            </span>
                            <strong>{o.count}</strong>
                          </span>
                          <span aria-hidden="true" style={{ display: 'block', height: 6, borderRadius: 3, background: 'var(--parchment)' }}>
                            <span style={{ display: 'block', height: '100%', width: `${(o.count / max) * 100}%`, borderRadius: 3, background: 'var(--sage)' }} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState icon="utensils" title="No meals chosen yet" description="Meal choices appear here as guests RSVP." />
                  )}
                </section>

                <section className={styles.card} aria-labelledby="dietary">
                  <div className={styles.cardHeader}>
                    <h2 id="dietary" className={styles.cardTitle}>
                      Dietary restrictions ({m.dietary.length})
                    </h2>
                  </div>
                  <p className={styles.muted} style={{ marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                    Guest-reported requirements for catering planning. Confirm ingredients, allergens, and cross-contact controls directly with your caterer.
                  </p>
                  <DataTable<DietaryRow>
                    caption="Dietary restrictions"
                    rows={m.dietary}
                    getRowId={(d) => d.guestId ?? `${d.householdName}-${d.guestName}`}
                    pageSize={10}
                    initialSort={{ key: 'guest', dir: 'asc' }}
                    empty={<p className={styles.muted}>No dietary restrictions reported yet.</p>}
                    columns={[
                      {
                        key: 'guest',
                        header: 'Guest',
                        rowHeader: true,
                        sortValue: (d) => d.guestName,
                        render: (d) => (
                          <span>
                            <span className={styles.cellPrimary}>{d.guestName}</span>
                            <span className={styles.cellSub}>{d.householdName}</span>
                          </span>
                        ),
                      },
                      { key: 'restriction', header: 'Restriction', className: styles.wrap, render: (d) => d.restriction },
                      { key: 'meal', header: 'Meal', render: (d) => d.mealLabel ?? <span className={styles.muted}>—</span> },
                      { key: 'table', header: 'Table', sortValue: (d) => d.tableName ?? '~', render: (d) => d.tableName ?? <span className={styles.muted}>Unassigned</span> },
                    ]}
                  />
                </section>
              </div>

              <GuestSelections rows={rows} options={options} onChanged={reloadAll} />
            </>
          );
        }}
      </AsyncBoundary>
    </div>
  );
}

type MealFilter = 'all' | 'missing' | 'chosen' | 'archived';

/** Attending guests and their meals, with a per-guest edit for changes made by phone or email. */
function GuestSelections({ rows, options, onChanged }: { rows: GuestRow[]; options: Array<{ id: string; active?: boolean }>; onChanged: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MealFilter>('all');
  const [editing, setEditing] = useState<GuestRow | null>(null);
  const inactiveMealIds = useMemo(() => new Set(options.filter((o) => o.active === false).map((o) => o.id)), [options]);
  const attending = useMemo(() => rows.filter((r) => r.rsvpStatus === 'attending' && !r.guest.archived), [rows]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return attending.filter((r) => {
      if (filter === 'missing' && r.mealOptionId) return false;
      if (filter === 'chosen' && !r.mealOptionId) return false;
      if (filter === 'archived' && !(r.mealOptionId && inactiveMealIds.has(r.mealOptionId))) return false;
      return !q || [`${r.guest.firstName} ${r.guest.lastName}`, r.household.name, r.mealLabel ?? ''].some((v) => v.toLowerCase().includes(q));
    });
  }, [attending, query, filter, inactiveMealIds]);

  return (
    <section className={styles.card} aria-labelledby="guest-meals">
      <div className={styles.cardHeader}>
        <h2 id="guest-meals" className={styles.cardTitle}>
          Guest meal selections
        </h2>
      </div>
      <div className={styles.toolbar} style={{ marginBottom: '1rem' }}>
        <SearchInput value={query} onChange={setQuery} label="Search guest meals" placeholder="Search guest, household or meal…" />
        <FilterSelect
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All attending' },
            { value: 'missing', label: 'Missing a meal' },
            { value: 'chosen', label: 'Meal chosen' },
            { value: 'archived', label: 'Hidden / unavailable meal' },
          ]}
        />
      </div>
      <DataTable<GuestRow>
        caption="Guest meal selections"
        rows={shown}
        getRowId={(r) => r.guest.id}
        pageSize={10}
        initialSort={{ key: 'guest', dir: 'asc' }}
        empty={<p className={styles.muted}>No attending guests match.</p>}
        columns={[
          {
            key: 'guest',
            header: 'Guest',
            rowHeader: true,
            sortValue: (r) => `${r.guest.lastName} ${r.guest.firstName}`,
            render: (r) => (
              <span>
                <span className={styles.cellPrimary}>
                  {r.guest.firstName} {r.guest.lastName}
                </span>
                <span className={styles.cellSub}>
                  {r.household.name}
                  {r.guest.ageGroup === 'child' ? ' · Child' : r.guest.plusOneOf ? ' · Plus-one' : ''}
                </span>
              </span>
            ),
          },
          {
            key: 'meal',
            header: 'Meal',
            sortValue: (r) => r.mealLabel ?? '~',
            render: (r) =>
              r.mealLabel ? (
                <span>
                  {r.mealLabel}
                  {r.mealOptionId && inactiveMealIds.has(r.mealOptionId) && (
                    <span className={mealStyles.tagMuted} style={{ marginLeft: '0.45rem' }}>
                      Hidden from guests
                    </span>
                  )}
                </span>
              ) : (
                <span className={styles.muted}>Not chosen</span>
              ),
          },
          { key: 'dietary', header: 'Dietary', className: styles.wrap, render: (r) => r.dietary ?? <span className={styles.muted}>—</span> },
          {
            key: 'actions',
            header: '',
            align: 'end',
            render: (r) => (
              <button
                type="button"
                className={styles.actionButton}
                disabled={!can('rsvps.manage')}
                onClick={() => setEditing(r)}
                aria-label={`Change meal for ${r.guest.firstName} ${r.guest.lastName}`}
                title="Change meal"
              >
                <Icon name="edit" size={17} />
              </button>
            ),
          },
        ]}
      />
      {editing && (
        <GuestMealDialog
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast(`Meal updated for ${editing.guest.firstName}`);
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
