import type { SeatAssignment, Table } from '@/types';
import { clock } from '@/utils/clock';
import { createId } from '@/utils/ids';
import type { SeatingService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { guestRsvpStatus } from './queries';
import { actorFromSession, requireSession } from './session';

function validateTable(input: Partial<Omit<Table, 'id'>>) {
  if (input.name !== undefined && !input.name.trim()) throw new ServiceError('VALIDATION', 'Table name is required.', { name: 'Table name is required.' });
  if (input.capacity !== undefined && (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 30))
    throw new ServiceError('VALIDATION', 'Capacity must be between 1 and 30.', { capacity: 'Capacity must be between 1 and 30.' });
}

export const mockSeatingService: SeatingService = {
  async listTables(): Promise<Table[]> {
    await simulateRequest(150, 350);
    requireSession();
    return clone(getDb().tables);
  },

  async listAssignments(): Promise<SeatAssignment[]> {
    await simulateRequest(150, 350);
    requireSession();
    return clone(getDb().seats);
  },

  async createTable(input: Omit<Table, 'id'>): Promise<Table> {
    await simulateRequest(150, 350);
    requireSession('seating.manage');
    validateTable(input);
    return mutate((db) => {
      if (db.tables.some((t) => t.name.toLowerCase() === input.name.trim().toLowerCase()))
        throw new ServiceError('CONFLICT', 'A table with that name already exists.', { name: 'A table with that name already exists.' });
      const table: Table = { ...input, name: input.name.trim(), id: createId('table') };
      db.tables.push(table);
      return clone(table);
    });
  },

  async updateTable(tableId: string, input: Partial<Omit<Table, 'id'>>): Promise<Table> {
    await simulateRequest(150, 350);
    requireSession('seating.manage');
    validateTable(input);
    return mutate((db) => {
      const table = db.tables.find((t) => t.id === tableId);
      if (!table) throw new ServiceError('NOT_FOUND', 'Table not found.');
      Object.assign(table, input, input.name ? { name: input.name.trim() } : {});
      return clone(table);
    });
  },

  async deleteTable(tableId: string): Promise<void> {
    await simulateRequest(150, 350);
    requireSession('seating.manage');
    mutate((db) => {
      db.tables = db.tables.filter((t) => t.id !== tableId);
      db.seats = db.seats.filter((s) => s.tableId !== tableId);
    });
  },

  async assignGuest(guestId: string, tableId: string | null): Promise<SeatAssignment[]> {
    await simulateRequest(120, 300);
    const session = requireSession('seating.manage');
    return mutate((db) => {
      const guest = db.guests.find((g) => g.id === guestId);
      if (!guest) throw new ServiceError('NOT_FOUND', 'Guest not found.');
      if (tableId && guestRsvpStatus(db, guestId, guest.householdId) === 'declined')
        throw new ServiceError('CONFLICT', `${guest.firstName} has declined and cannot be seated.`);
      if (tableId && !db.tables.some((t) => t.id === tableId)) throw new ServiceError('NOT_FOUND', 'Table not found.');
      db.seats = db.seats.filter((s) => s.guestId !== guestId);
      if (tableId) db.seats.push({ guestId, tableId });
      const tableName = db.tables.find((t) => t.id === tableId)?.name;
      db.audit.push({
        id: createId('evt'),
        type: 'seating.updated',
        at: new Date(clock.now()).toISOString(),
        actor: actorFromSession(session),
        householdId: guest.householdId,
        summary: tableName ? `Seated ${guest.firstName} ${guest.lastName} at ${tableName}` : `Unassigned ${guest.firstName} ${guest.lastName}`,
      });
      return clone(db.seats);
    });
  },
};
