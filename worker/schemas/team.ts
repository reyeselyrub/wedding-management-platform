import { z } from 'zod';

/**
 * Assignable team roles through wedding-level team management.
 * `owner` is intentionally excluded: owner memberships are provisioned only
 * through the restricted studio provisioning workflow, and ownership transfer
 * is disabled through standard role edits.
 */
export const assignableTeamRoleSchema = z.enum(['partner', 'planner', 'coordinator', 'viewer']);

export const createTeamInvitationSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(254),
    name: z.string().trim().min(1, 'Please enter the invitee name.').max(160),
    role: assignableTeamRoleSchema,
  })
  .strict();

export const updateTeamMemberRoleSchema = z
  .object({
    role: assignableTeamRoleSchema,
  })
  .strict();

export const selectActiveWeddingSchema = z
  .object({
    weddingId: z.string().uuid('A valid wedding identifier is required.'),
  })
  .strict();
