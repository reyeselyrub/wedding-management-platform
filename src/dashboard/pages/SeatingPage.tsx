import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Dialog } from '@/components/ui/Dialog';
import { SelectField, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { EmptyState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useAsync } from '@/hooks/useAsync';
import { guestService, seatingService } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { SeatAssignment, SeatingEligibleGuest, SeatingStatistics, Table, TableCateringSummary } from '@/types';
import { cx } from '@/utils/cx';
import { PermissionNotice } from '../components/Can';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import { StatCard } from '../components/StatCard';
import { SearchInput } from '../components/Toolbar';
import styles from '../dashboard.module.css';
import s from './SeatingPage.module.css';

const fullName = (g: SeatingEligibleGuest) => `${g.firstName} ${g.lastName}`.trim();

function buildDemoTableCatering(
  tables: Table[],
  byTable: Map<string, SeatingEligibleGuest[]>,
): Map<string, TableCateringSummary> {
  const map = new Map<string, TableCateringSummary>();
  for (const t of tables) {
    const seated = byTable.get(t.id) ?? [];
    const optionCounts = new Map<string, { label: string; count: number }>();
    let missingSelections = 0;
    const dietary: TableCateringSummary['dietary'] = [];
    for (const g of seated) {
      if (g.mealLabel) {
        const key = g.mealOptionId ?? g.mealLabel;
        const prev = optionCounts.get(key);
        optionCounts.set(key, { label: g.mealLabel, count: (prev?.count ?? 0) + 1 });
      } else {
        missingSelections += 1;
      }
      if (g.dietary) {
        dietary.push({
          guestId: g.guestId,
          guestName: fullName(g),
          restriction: g.dietary,
          ...(g.mealLabel ? { mealLabel: g.mealLabel } : {}),
        });
      }
    }
    map.set(t.id, {
      tableId: t.id,
      tableName: t.name,
      capacity: t.capacity,
      occupiedSeats: seated.length,
      remainingSeats: Math.max(0, t.capacity - seated.length),
      isFull: seated.length >= t.capacity,
      byOption: Array.from(optionCounts.entries()).map(([optionId, v]) => ({
        optionId,
        label: v.label,
        category: 'other',
        active: true,
        count: v.count,
      })),
      missingSelections,
      archivedSelectionsCount: 0,
      dietaryCount: dietary.length,
      dietaryRedacted: false,
      dietary,
      cateringNotice:
        'Guest-reported requirements for catering planning. Confirm ingredients, allergens, and cross-contact controls directly with your caterer.',
    });
  }
  return map;
}

interface LoadedSeatingState {
  tables: Table[];
  seats: SeatAssignment[];
  guests: SeatingEligibleGuest[];
  statistics?: SeatingStatistics;
  tableCateringById: Map<string, TableCateringSummary>;
  serverEnforcedCapacity: boolean;
}

export default function SeatingPage() {
  const { can } = useAuth();
  const toast = useToast();
  const editable = can('seating.manage');
  const canViewDietary = can('rsvps.manage');

  const state = useAsync<LoadedSeatingState>(async () => {
    if (seatingService.getSeatingPlan) {
      const plan = await seatingService.getSeatingPlan();
      return {
        tables: plan.tables,
        seats: plan.assignments,
        guests: plan.eligibleGuests,
        statistics: plan.statistics,
        tableCateringById: new Map(plan.tableCatering.map((c) => [c.tableId, c])),
        serverEnforcedCapacity: true,
      };
    }

    // Standalone credential-free demo mode fallback using mockSeatingService + mockGuestService
    const [tables, seats, guestRows] = await Promise.all([
      seatingService.listTables(),
      seatingService.listAssignments(),
      guestService.listGuestRows(),
    ]);
    const attending = guestRows.filter((g) => !g.guest.archived && g.rsvpStatus === 'attending');
    const seatByGuest = new Map(seats.map((x) => [x.guestId, x.tableId]));
    const tableNameById = new Map(tables.map((t) => [t.id, t.name]));

    const guests: SeatingEligibleGuest[] = attending.map((r) => {
      const tid = seatByGuest.get(r.guest.id) ?? null;
      return {
        guestId: r.guest.id,
        firstName: r.guest.firstName,
        lastName: r.guest.lastName,
        householdId: r.household.id,
        householdName: r.household.name,
        isPlusOne: Boolean(r.guest.plusOneOf),
        ageGroup: r.guest.ageGroup,
        tableId: tid,
        tableName: tid ? (tableNameById.get(tid) ?? null) : null,
        seatNumber: null,
        mealOptionId: r.mealOptionId ?? null,
        mealLabel: r.mealLabel ?? null,
        mealActive: r.mealLabel ? true : null,
        hasDietaryNote: Boolean(r.dietary?.trim()),
        ...(r.dietary?.trim() ? { dietary: r.dietary.trim() } : {}),
      };
    });

    return {
      tables,
      seats,
      guests,
      tableCateringById: new Map(),
      serverEnforcedCapacity: false,
    };
  });

  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Table | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Table | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const data = state.data;
  const byTable = useMemo(() => {
    const map = new Map<string, SeatingEligibleGuest[]>();
    if (!data) return map;
    const guestById = new Map(data.guests.map((g) => [g.guestId, g]));
    for (const seat of data.seats) {
      const g = guestById.get(seat.guestId);
      if (!g) continue;
      let list = map.get(seat.tableId);
      if (!list) {
        list = [];
        map.set(seat.tableId, list);
      }
      list.push(g);
    }
    return map;
  }, [data]);

  const effectiveTableCatering = useMemo(() => {
    if (!data) return new Map<string, TableCateringSummary>();
    return data.serverEnforcedCapacity
      ? data.tableCateringById
      : buildDemoTableCatering(data.tables, byTable);
  }, [data, byTable]);

  const unassigned = useMemo(() => {
    if (!data) return [];
    const seated = new Set(data.seats.map((x) => x.guestId));
    const q = query.trim().toLowerCase();
    return data.guests.filter(
      (g) =>
        !seated.has(g.guestId) &&
        (!q || fullName(g).toLowerCase().includes(q) || g.householdName.toLowerCase().includes(q)),
    );
  }, [data, query]);

  const assign = async (g: SeatingEligibleGuest, tableId: string | null) => {
    setPending(g.guestId);
    try {
      const seats = await seatingService.assignGuest(g.guestId, tableId);
      const table = data?.tables.find((t) => t.id === tableId);
      if (data && !data.serverEnforcedCapacity) {
        state.setData({ ...data, seats });
        toast(table ? `${fullName(g)} seated at ${table.name}` : `${fullName(g)} moved to unassigned`);
        const count = (byTable.get(tableId ?? '')?.length ?? 0) + 1;
        if (table && count > table.capacity) toast(`${table.name} is now over capacity (${count} / ${table.capacity}).`, 'error');
      } else {
        toast(table ? `${fullName(g)} seated at ${table.name}` : `${fullName(g)} moved to unassigned`);
        await state.reload();
      }
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setPending(null);
    }
  };

  const tableOptions = (exclude?: string) => [
    ...(data?.tables ?? [])
      .filter((t) => t.id !== exclude)
      .map((t) => {
        const used = byTable.get(t.id)?.length ?? 0;
        return { value: t.id, label: `${t.name} (${used}/${t.capacity}${used >= t.capacity ? ', full' : ''})` };
      }),
  ];

  return (
    <div className={styles.page}>
      <PageHeader
        title="Seating"
        intro="Only confirmed attending guests appear here. Organize reception tables, move guests between tables, and review table-level catering counts."
        actions={
          editable && (
            <Button look="app" icon="plus" onClick={() => setEditing('new')}>
              Add table
            </Button>
          )
        }
      />
      {!editable && <PermissionNotice permission="seating.manage" />}
      <AsyncBoundary state={state} reload={state.reload} label="Loading seating plan…">
        {(d) => {
          const seatsTotal = d.statistics?.totalCapacity ?? d.tables.reduce((n, t) => n + t.capacity, 0);
          const over = d.tables.filter((t) => (byTable.get(t.id)?.length ?? 0) > t.capacity);
          const confirmedCount = d.statistics?.confirmedAttendees ?? d.guests.length;
          const seatedCount =
            d.statistics?.seatedAttendees ??
            d.guests.length - d.guests.filter((g) => !d.seats.some((x) => x.guestId === g.guestId)).length;
          const unassignedCount = d.statistics?.unassignedAttendees ?? Math.max(0, confirmedCount - seatedCount);
          const remainingSeats = d.statistics?.remainingSeats ?? seatsTotal - seatedCount;
          const anyDietary = Array.from(effectiveTableCatering.values()).some((c) => c.dietaryCount > 0);

          return (
            <>
              <div className={styles.statGrid}>
                <StatCard label="Attending guests" value={confirmedCount} icon="users" />
                <StatCard label="Seated" value={seatedCount} icon="check" />
                <StatCard label="Unassigned" value={unassignedCount} icon="clock" />
                <StatCard label="Seats available" value={`${remainingSeats} of ${seatsTotal}`} icon="table" />
              </div>
              {over.length > 0 && (
                <div className={styles.dangerNotice} role="alert">
                  <Icon name="alert" size={18} />
                  <p>
                    Over capacity: {over.map((t) => `${t.name} (${byTable.get(t.id)?.length} / ${t.capacity})`).join(', ')}. Move a guest or raise the table’s capacity.
                  </p>
                </div>
              )}
              <div className={s.layout}>
                <section className={cx(styles.card, s.unassigned)} aria-labelledby="unassigned-title">
                  <div className={styles.cardHeader}>
                    <h2 id="unassigned-title" className={styles.cardTitle}>
                      Unassigned ({unassignedCount})
                    </h2>
                  </div>
                  <SearchInput value={query} onChange={setQuery} label="Search unassigned guests" placeholder="Search guests…" />
                  {unassigned.length ? (
                    <ul className={s.guestList}>
                      {unassigned.map((g) => (
                        <li key={g.guestId} className={s.guest}>
                          <span>
                            <span className={styles.cellPrimary}>{fullName(g)}</span>
                            <span className={styles.cellSub}>
                              {g.householdName}
                              {g.isPlusOne ? ' · Plus-one' : ''}
                              {canViewDietary && g.dietary ? ` · ${g.dietary}` : ''}
                            </span>
                          </span>
                          <GuestSelect
                            label={`Assign ${fullName(g)} to a table`}
                            placeholder="Assign…"
                            options={tableOptions()}
                            disabled={!editable || pending === g.guestId}
                            onChange={(v) => void assign(g, v)}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className={styles.muted}>{query ? 'No unassigned guests match.' : 'Everyone attending has a seat. ✦'}</p>
                  )}
                </section>

                <div className={s.tables}>
                  {d.tables.length === 0 && <EmptyState icon="table" title="No tables yet" description="Add your first table to start the seating plan." />}
                  {d.tables.map((t) => {
                    const guests = byTable.get(t.id) ?? [];
                    const remaining = t.capacity - guests.length;
                    const catering = effectiveTableCatering.get(t.id);
                    return (
                      <section key={t.id} className={cx(styles.card, s.table)} data-over={remaining < 0 || undefined} aria-labelledby={`t-${t.id}`}>
                        <header className={s.tableHead}>
                          <div>
                            <h2 id={`t-${t.id}`} className={styles.cardTitle}>
                              {t.name}
                            </h2>
                            <p className={s.capacity}>
                              {t.shape === 'round' ? 'Round' : 'Long'} table · {guests.length} / {t.capacity} seated ·{' '}
                              <strong>{remaining < 0 ? `${-remaining} over capacity` : `${remaining} ${remaining === 1 ? 'seat' : 'seats'} left`}</strong>
                            </p>
                          </div>
                          {editable && (
                            <div className={styles.rowActions}>
                              <button type="button" className={styles.actionButton} onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`} title="Rename or change capacity">
                                <Icon name="edit" size={17} />
                              </button>
                              <button type="button" className={styles.actionButton} onClick={() => setDeleting(t)} aria-label={`Delete ${t.name}`} title="Delete table">
                                <Icon name="trash" size={17} />
                              </button>
                            </div>
                          )}
                        </header>
                        <div className={s.meter} aria-hidden="true">
                          <span style={{ width: `${Math.min(100, (guests.length / t.capacity) * 100)}%` }} />
                        </div>
                        {catering && guests.length > 0 && (
                          <div className={s.cateringStrip} aria-label={`${t.name} catering summary`}>
                            {catering.byOption.map((opt) => (
                              <span key={opt.optionId} className={s.cateringTag}>
                                {opt.count} {opt.label}
                                {!opt.active ? ' (hidden)' : ''}
                              </span>
                            ))}
                            {catering.missingSelections > 0 && (
                              <span className={cx(s.cateringTag, s.cateringWarn)}>
                                {catering.missingSelections} missing meal
                              </span>
                            )}
                            {catering.dietaryCount > 0 && (
                              <span className={s.cateringTag}>
                                {catering.dietaryCount} dietary {catering.dietaryCount === 1 ? 'note' : 'notes'}
                                {catering.dietaryRedacted ? ' (restricted)' : ''}
                              </span>
                            )}
                          </div>
                        )}
                        {guests.length ? (
                          <ul className={s.guestList}>
                            {guests.map((g) => (
                              <li key={g.guestId} className={s.guest}>
                                <span>
                                  <span className={styles.cellPrimary}>{fullName(g)}</span>
                                  <span className={styles.cellSub}>
                                    {g.mealLabel ?? 'No meal yet'}
                                    {g.mealActive === false ? ' (hidden)' : ''}
                                    {canViewDietary && g.dietary ? ` · ${g.dietary}` : ''}
                                  </span>
                                </span>
                                <GuestSelect
                                  label={`Move ${fullName(g)}`}
                                  placeholder="Move…"
                                  options={[...tableOptions(t.id), { value: '__none', label: 'Unassign' }]}
                                  disabled={!editable || pending === g.guestId}
                                  onChange={(v) => void assign(g, v === '__none' ? null : v)}
                                />
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className={styles.muted}>No one seated yet.</p>
                        )}
                      </section>
                    );
                  })}
                </div>
              </div>
              {anyDietary && (
                <p className={s.cateringNote}>
                  Guest-reported dietary notes are for catering planning only. Confirm ingredients, allergens, and cross-contact controls directly with your caterer.
                </p>
              )}
            </>
          );
        }}
      </AsyncBoundary>

      {editing && (
        <TableDialog
          table={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            toast(msg);
            void state.reload();
          }}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${deleting?.name ?? 'table'}?`}
        confirmLabel="Delete table"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await seatingService.deleteTable(deleting.id, { expectedVersion: deleting.version });
            toast(`${deleting.name} deleted. Its guests are now unassigned.`);
            void state.reload();
          } catch (e) {
            toast(errorMessage(e), 'error');
          }
        }}
      >
        {byTable.get(deleting?.id ?? '')?.length
          ? `${byTable.get(deleting?.id ?? '')?.length} seated guests will move back to the unassigned list. No guest is removed from the wedding.`
          : 'This table has no guests.'}
      </ConfirmDialog>
    </div>
  );
}

/** A select that acts as a one-shot action and resets after choosing. */
function GuestSelect({ label, placeholder, options, disabled, onChange }: { label: string; placeholder: string; options: Array<{ value: string; label: string }>; disabled?: boolean; onChange: (v: string) => void }) {
  return (
    <select
      className={cx(styles.select, s.guestSelect)}
      aria-label={label}
      value=""
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value) onChange(e.target.value);
      }}
    >
      <option value="">{placeholder}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TableDialog({ table, onClose, onSaved }: { table: Table | null; onClose: () => void; onSaved: (msg: string) => void }) {
  const [form, setForm] = useState({ name: table?.name ?? '', capacity: String(table?.capacity ?? 8), shape: table?.shape ?? 'round' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const save = async () => {
    const capacity = Number(form.capacity);
    const local: Record<string, string> = {};
    if (!form.name.trim()) local.name = 'Give the table a name.';
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 30) local.capacity = 'Capacity must be a whole number between 1 and 30.';
    setErrors(local);
    if (Object.keys(local).length) return;
    setBusy(true);
    setFormError(null);
    try {
      const input = { name: form.name, capacity, shape: form.shape as Table['shape'] };
      if (table) {
        await seatingService.updateTable(table.id, {
          ...input,
          ...(table.version !== undefined ? { expectedVersion: table.version } : {}),
        });
      } else {
        await seatingService.createTable(input);
      }
      onSaved(table ? 'Table updated' : `${form.name.trim()} added`);
    } catch (e) {
      if (isServiceError(e) && Object.keys(e.fieldErrors).length) setErrors(e.fieldErrors);
      else setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={table ? `Edit ${table.name}` : 'Add a table'}
      size="sm"
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button look="app" loading={busy} onClick={save}>
            {table ? 'Save' : 'Add table'}
          </Button>
        </>
      }
    >
      <form
        className={styles.formGrid}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        <TextField label="Table name" className={styles.full} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errors.name} maxLength={40} />
        <TextField label="Capacity" type="number" inputMode="numeric" min={1} max={30} value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} error={errors.capacity} />
        <SelectField
          label="Shape"
          value={form.shape}
          onChange={(e) => setForm({ ...form, shape: e.target.value as Table['shape'] })}
          options={[
            { value: 'round', label: 'Round' },
            { value: 'long', label: 'Long' },
          ]}
        />
        {formError && (
          <p role="alert" className={styles.full} style={{ color: 'var(--color-danger)' }}>
            {formError}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
