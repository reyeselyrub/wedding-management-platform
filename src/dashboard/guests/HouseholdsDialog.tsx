import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox, SelectField, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/context/ToastContext';
import { guestService } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { GuestRow, Household } from '@/types';
import styles from '../dashboard.module.css';

interface HouseholdsDialogProps {
  households: Household[];
  rows: GuestRow[];
  onClose: () => void;
  onChanged: () => void;
}

const parseTags = (raw: string): string[] =>
  Array.from(
    new Set(
      raw
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  );

/**
 * Household & invitation group management dialog.
 * Supports creating households, editing names/greetings/tags/plus-one allowances,
 * inspecting active household members, and assigning the primary household contact.
 */
export function HouseholdsDialog({ households, rows, onClose, onChanged }: HouseholdsDialogProps) {
  const toast = useToast();
  const [mode, setMode] = useState<'list' | 'create' | 'edit'>('list');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [salutation, setSalutation] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [plusOneAllowed, setPlusOneAllowed] = useState(false);
  const [primaryGuestId, setPrimaryGuestId] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sortedHouseholds = useMemo(
    () => [...households].sort((a, b) => a.name.localeCompare(b.name)),
    [households],
  );

  const membersByHousehold = useMemo(() => {
    const map = new Map<string, GuestRow[]>();
    for (const r of rows) {
      if (r.guest.archived) continue;
      const list = map.get(r.household.id) ?? [];
      list.push(r);
      map.set(r.household.id, list);
    }
    return map;
  }, [rows]);

  const startCreate = () => {
    setMode('create');
    setEditingId(null);
    setName('');
    setSalutation('');
    setTagsRaw('');
    setPlusOneAllowed(false);
    setPrimaryGuestId('');
    setErrors({});
    setFormError(null);
  };

  const startEdit = (h: Household) => {
    const activeMembers = (membersByHousehold.get(h.id) ?? []).filter((r) => !r.guest.plusOneOf);
    const currentPrimary = activeMembers.find((r) => r.guest.isPrimary)?.guest.id ?? h.primaryGuestId ?? '';
    setMode('edit');
    setEditingId(h.id);
    setName(h.name);
    setSalutation(h.salutation);
    setTagsRaw(h.tags.join(', '));
    setPlusOneAllowed(h.plusOneAllowed);
    setPrimaryGuestId(currentPrimary);
    setErrors({});
    setFormError(null);
  };

  const submit = async () => {
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const tags = parseTags(tagsRaw);
      if (mode === 'create') {
        const created = await guestService.createHousehold({
          name: name.trim(),
          salutation: salutation.trim() || undefined,
          plusOneAllowed,
          tags,
        });
        toast(`Household “${created.name}” created`);
      } else if (mode === 'edit' && editingId) {
        const updated = await guestService.updateHousehold(editingId, {
          name: name.trim(),
          salutation: salutation.trim() || undefined,
          plusOneAllowed,
          tags,
          primaryGuestId: primaryGuestId || undefined,
        });
        toast(`Household “${updated.name}” updated`);
      }
      setMode('list');
      setEditingId(null);
      onChanged();
    } catch (e) {
      if (isServiceError(e) && (e.code === 'VALIDATION' || e.code === 'CONFLICT')) {
        setErrors(e.fieldErrors);
        setFormError(Object.keys(e.fieldErrors).length ? null : e.message);
      } else {
        setFormError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const editingMembers = editingId
    ? (membersByHousehold.get(editingId) ?? []).filter((r) => !r.guest.plusOneOf)
    : [];

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={mode === 'create' ? 'New household' : mode === 'edit' ? 'Edit household' : 'Households & invitation groups'}
      description={
        mode === 'list'
          ? 'Group invited guests who share one invitation. Move individual guests between households from their Edit dialog.'
          : 'Configure household naming, invitation greeting, tags, and plus-one allowance.'
      }
      footer={
        mode === 'list' ? (
          <>
            <Button look="app" variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button look="app" icon="plus" onClick={startCreate}>
              New household
            </Button>
          </>
        ) : (
          <>
            <Button look="app" variant="ghost" onClick={() => setMode('list')} disabled={busy}>
              Back
            </Button>
            <Button look="app" loading={busy} onClick={() => void submit()}>
              {mode === 'create' ? 'Create household' : 'Save household'}
            </Button>
          </>
        )
      }
    >
      {mode === 'list' ? (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          {sortedHouseholds.length === 0 ? (
            <p className={styles.muted}>No households created yet. Create one now, or add guests directly.</p>
          ) : (
            sortedHouseholds.map((h) => {
              const members = membersByHousehold.get(h.id) ?? [];
              return (
                <div
                  key={h.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '0.5rem',
                    padding: '0.85rem 1rem',
                    display: 'grid',
                    gap: '0.4rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
                    <div>
                      <strong style={{ display: 'block' }}>{h.name}</strong>
                      <span className={styles.muted} style={{ fontSize: '0.85rem' }}>
                        Greeting: “{h.salutation}” · {members.length} {members.length === 1 ? 'guest' : 'guests'} · {h.seatsAllocated}{' '}
                        {h.seatsAllocated === 1 ? 'seat' : 'seats'}
                        {h.plusOneAllowed ? ' · Plus-one allowed' : ''}
                      </span>
                    </div>
                    <Button look="app" variant="secondary" size="sm" icon="edit" onClick={() => startEdit(h)}>
                      Edit
                    </Button>
                  </div>
                  {members.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', fontSize: '0.82rem' }}>
                      {members.map((m) => (
                        <span
                          key={m.guest.id}
                          style={{
                            padding: '0.15rem 0.5rem',
                            borderRadius: '999px',
                            background: 'var(--bg-soft, rgba(0,0,0,0.04))',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          {m.guest.firstName} {m.guest.lastName}
                          {m.guest.isPrimary ? ' (Primary)' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {h.tags.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', fontSize: '0.78rem' }}>
                      {h.tags.map((tag) => (
                        <span key={tag} className={styles.muted}>
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <form
          className={styles.formGrid}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          noValidate
        >
          <TextField
            label="Household name"
            hint="Admin-facing group name, e.g. “Moretti family”."
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={errors.name}
          />
          <TextField
            label="Invitation greeting"
            optional
            hint="Shown on the invitation, e.g. “Anna & Luca”."
            value={salutation}
            onChange={(e) => setSalutation(e.target.value)}
            error={errors.salutation}
          />
          <TextField
            label="Tags"
            optional
            className={styles.full}
            hint="Comma-separated labels for filtering, e.g. family, university, bride-side."
            value={tagsRaw}
            onChange={(e) => setTagsRaw(e.target.value)}
            error={errors.tags}
          />
          {mode === 'edit' && editingMembers.length > 0 && (
            <SelectField
              label="Primary household contact"
              className={styles.full}
              value={primaryGuestId}
              options={editingMembers.map((m) => ({
                value: m.guest.id,
                label: `${m.guest.firstName} ${m.guest.lastName}${m.guest.email ? ` (${m.guest.email})` : ''}`,
              }))}
              onChange={(e) => setPrimaryGuestId(e.target.value)}
              error={errors.primaryGuestId}
            />
          )}
          <div className={styles.full}>
            <Checkbox
              label="Allow a plus-one"
              description="Allocates one extra seat for this household’s invitation."
              checked={plusOneAllowed}
              onChange={(e) => setPlusOneAllowed(e.target.checked)}
            />
          </div>
          {formError && (
            <div className={`${styles.full} ${styles.dangerNotice}`} role="alert">
              <Icon name="alert" size={16} />
              <p>{formError}</p>
            </div>
          )}
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  );
}
