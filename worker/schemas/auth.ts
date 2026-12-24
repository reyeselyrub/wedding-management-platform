import { z } from 'zod';
import type { AuthAssuranceLevel, Permission, WeddingMembershipSummary, WeddingRole } from '../auth/types';

/**
 * Strict request & explicit response schemas for Phase 3A & 3B authentication,
 * MFA, account activation, and password recovery endpoints.
 * Never returns raw Supabase Auth responses, access tokens, or refresh tokens.
 */

export const strongPasswordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long.')
  .max(128, 'Password must be 128 characters or fewer.')
  .refine((v) => /[a-z]/.test(v), 'Password must include at least one lowercase letter.')
  .refine((v) => /[A-Z]/.test(v), 'Password must include at least one uppercase letter.')
  .refine((v) => /\d/.test(v), 'Password must include at least one number.');

export const loginRequestSchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(3, 'Enter a valid email address.')
      .max(254, 'Email address is too long.')
      .email('Enter a valid email address.'),
    password: z
      .string()
      .min(1, 'Password is required.')
      .max(256, 'Password is too long.'),
  })
  .strict();

export type LoginRequestInput = z.infer<typeof loginRequestSchema>;

export const mfaEnrollRequestSchema = z
  .object({
    friendlyName: z
      .string()
      .trim()
      .min(1, 'Enter a label for this authenticator.')
      .max(80, 'Authenticator label is too long.')
      .optional(),
  })
  .strict();

export const mfaChallengeRequestSchema = z
  .object({
    factorId: z.string().uuid('A valid authenticator factor ID is required.'),
  })
  .strict();

export const mfaVerifyRequestSchema = z
  .object({
    factorId: z.string().uuid('A valid authenticator factor ID is required.'),
    challengeId: z.string().uuid('A valid challenge ID is required.'),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6-digit verification code from your authenticator app.'),
  })
  .strict();

export const mfaFactorIdRequestSchema = z
  .object({
    factorId: z.string().uuid('A valid authenticator factor ID is required.'),
  })
  .strict();

export const mfaRecoveryRequestSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(5, 'Please briefly explain why you need authenticator recovery.')
      .max(400, 'Recovery reason must be 400 characters or fewer.'),
  })
  .strict();

export const inspectInvitationRequestSchema = z
  .object({
    inviteToken: z
      .string()
      .trim()
      .min(20, 'Invalid invitation link.')
      .max(200, 'Invalid invitation link.'),
  })
  .strict();

export const activateAccountRequestSchema = z
  .object({
    inviteToken: z.string().trim().min(20, 'Invalid invitation link.').max(200),
    tokenHash: z.string().trim().min(10, 'Invalid email verification token.').max(256),
    fullName: z.string().trim().min(1, 'Please enter your full name.').max(160),
    password: strongPasswordSchema,
    accept: z.literal(true, { error: 'You must explicitly accept the invitation to continue.' }),
  })
  .strict();

export const acceptExistingInvitationRequestSchema = z
  .object({
    inviteToken: z.string().trim().min(20, 'Invalid invitation link.').max(200),
    accept: z.literal(true, { error: 'You must explicitly accept the invitation to continue.' }),
  })
  .strict();

export const passwordRecoveryRequestSchema = z
  .object({
    email: z.string().trim().email('Enter a valid email address.').max(254),
  })
  .strict();

export const passwordRecoveryConfirmSchema = z
  .object({
    tokenHash: z.string().trim().min(10, 'Invalid or expired recovery link.').max(256),
    newPassword: strongPasswordSchema,
  })
  .strict();

export interface SafeAuthUserView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role?: WeddingRole;
  readonly status?: 'active' | 'invited';
}

export interface AuthSessionResponseView {
  readonly authenticated: true;
  readonly status: 'mfa_required' | 'authenticated';
  readonly mfaRequired: boolean;
  readonly aal: AuthAssuranceLevel;
  readonly user: SafeAuthUserView;
  readonly activeWeddingId?: string | null;
  readonly memberships?: readonly WeddingMembershipSummary[];
  readonly permissions: readonly Permission[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly idleExpiresAt: string;
  readonly csrfToken: string;
  readonly requestId: string;
}

export interface AuthCsrfResponseView {
  readonly csrfToken: string;
  readonly requestId: string;
}

export interface AuthLogoutResponseView {
  readonly status: 'signed_out';
  readonly requestId: string;
}
