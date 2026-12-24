import type { InvitationContext } from '@/types';

/** "For Sophia & Daniel Bennett", "For The Okafor Family", "For Eleanor Whitfield". */
export function envelopeName(ctx: InvitationContext | null): string {
  if (!ctx) return 'Our family & friends';
  const m = ctx.members;
  if (m.length === 0) return ctx.household.salutation;
  if (m.length === 1) return `${m[0]!.firstName} ${m[0]!.lastName}`;
  const sameSurname = m.every((x) => x.lastName === m[0]!.lastName);
  if (m.length === 2 && sameSurname) return `${m[0]!.firstName} & ${m[1]!.firstName} ${m[0]!.lastName}`;
  if (sameSurname) return `The ${m[0]!.lastName} Family`;
  return ctx.household.salutation;
}

/** "Dear Sophia & Daniel," */
export const greeting = (ctx: InvitationContext | null) => (ctx ? `Dear ${ctx.household.salutation},` : 'Dear friends,');

export function seatsSentence(ctx: InvitationContext): string {
  const n = ctx.household.seatsAllocated;
  const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  const count = words[n] ?? String(n);
  return n === 1 ? 'We have reserved one seat in your honor.' : `We have reserved ${count} seats in your honor.`;
}
