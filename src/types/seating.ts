import type { AuditEvent } from './audit';
import type { ID, ISODateTime } from './common';
import type { MealCategory } from './wedding';

export interface Table {
  id: ID;
  name: string;
  capacity: number;
  shape: 'round' | 'long';
  notes?: string;
  eventId?: ID | null;
  sortOrder?: number;
  version?: number;
  occupancy?: number;
  remaining?: number;
  isFull?: boolean;
}

export interface SeatAssignment {
  guestId: ID;
  tableId: ID;
  seatNumber?: number | null;
  assignedAt?: ISODateTime;
}

export interface TableCateringSummary {
  tableId: ID;
  tableName: string;
  capacity: number;
  occupiedSeats: number;
  remainingSeats: number;
  isFull: boolean;
  byOption: Array<{
    optionId: ID;
    label: string;
    category: MealCategory;
    active: boolean;
    count: number;
  }>;
  missingSelections: number;
  archivedSelectionsCount: number;
  dietaryCount: number;
  dietaryRedacted: boolean;
  dietary: Array<{
    guestId: ID;
    guestName: string;
    restriction: string;
    mealLabel?: string;
  }>;
  cateringNotice: string;
}

export interface SeatingStatistics {
  confirmedAttendees: number;
  seatedAttendees: number;
  unassignedAttendees: number;
  confirmedPlusOnes: number;
  seatedPlusOnes: number;
  tableCount: number;
  totalCapacity: number;
  occupiedSeats: number;
  remainingSeats: number;
  fullTablesCount: number;
  overCapacityTablesCount: number;
  eventId: ID | null;
  eventTitle: string | null;
}

export interface SeatingEligibleGuest {
  guestId: ID;
  firstName: string;
  lastName: string;
  householdId: ID;
  householdName: string;
  isPlusOne: boolean;
  ageGroup: 'adult' | 'child';
  tableId: ID | null;
  tableName: string | null;
  seatNumber: number | null;
  mealOptionId: ID | null;
  mealLabel: string | null;
  mealActive: boolean | null;
  hasDietaryNote: boolean;
  dietary?: string;
}

export interface SeatingPlan {
  tables: Table[];
  assignments: SeatAssignment[];
  statistics: SeatingStatistics;
  tableCatering: TableCateringSummary[];
  eligibleGuests: SeatingEligibleGuest[];
  unassignedGuests: SeatingEligibleGuest[];
  history: AuditEvent[];
}
