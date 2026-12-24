/** Shared primitive aliases used across every domain model. */

/** Opaque identifier. Phase 2: UUIDv7 / ULID issued by the server. */
export type ID = string;

/** ISO-8601 date-time WITH offset, e.g. `2027-06-12T16:00:00+02:00`. */
export type ISODateTime = string;

/** ISO-8601 calendar date, e.g. `2027-04-30`. */
export type ISODate = string;

/** Absolute or root-relative URL. */
export type Url = string;

/** Server-provided paging envelope (mock services return all rows in one page). */
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
