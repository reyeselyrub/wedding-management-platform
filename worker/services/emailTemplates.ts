import { Errors } from '../errors/apiError';
import type { CommunicationKind } from '../schemas/communications';

/**
 * Phase 7A Multi-Tenant Branded Email Template Renderer.
 *
 * Security & Safety Invariants:
 * - Strict allowlist of merge variables (`ALLOWED_TEMPLATE_VARIABLES`).
 *   Unrecognized `{{...}}` placeholders fail closed with a controlled error.
 * - Zero executable template expressions (strict literal string replacement).
 * - All user-controlled text is HTML-escaped (`escapeHtml`) before insertion
 *   into the email-safe inline-styled HTML layout.
 * - All email headers (`subject`, `fromName`, `replyTo`) strip CR/LF characters
 *   to prevent SMTP/MIME header injection.
 * - CTA URLs are strictly validated to `https://` or loopback `http://127.0.0.1`
 *   / `http://localhost` (rejecting `javascript:`, `data:`, and arbitrary schemes).
 * - Preserves legitimate multilingual names, accents, apostrophes, and emojis.
 */

export const ALLOWED_TEMPLATE_VARIABLES = new Set([
  'salutation',
  'coupleNames',
  'weddingCity',
  'weddingDate',
  'rsvpDeadline',
  'invitationLink',
  'contactName',
  'rsvpSummary',
  'announcementNote',
  'dashboardLink',
]);

export const MAX_RENDERED_HTML_BYTES = 32_768;

export interface TemplateVariables {
  salutation: string;
  coupleNames: string;
  weddingCity: string;
  weddingDate: string;
  rsvpDeadline: string;
  invitationLink?: string;
  contactName?: string;
  rsvpSummary?: string;
  announcementNote?: string;
  dashboardLink?: string;
}

export interface RenderedEmailContent {
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody: string;
}

export function sanitizeEmailHeader(value: string, maxLen = 240): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\r\n\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function formatSenderHeader(displayName: string, fromAddress: string): string {
  const safeName = sanitizeEmailHeader(displayName, 90).replace(/["<>\\]/g, '');
  const safeAddr = sanitizeEmailHeader(fromAddress, 254);
  if (!safeName) return safeAddr;
  return `"${safeName}" <${safeAddr}>`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function validateSafeEmailUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    if (!isHttps && !isLoopbackHttp) {
      throw Errors.validation('Email CTA link must use https:// (or local loopback during development).');
    }
    return parsed.toString();
  } catch (err) {
    if (err instanceof Error && err.name === 'ApiError') throw err;
    throw Errors.validation('Email CTA link is not a valid URL.');
  }
}

export function assertAllowedTemplateVariables(templateText: string): void {
  const matches = templateText.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g);
  for (const m of matches) {
    const varName = m[1]?.trim() ?? '';
    if (!ALLOWED_TEMPLATE_VARIABLES.has(varName)) {
      throw Errors.validation(`Unsupported template variable: {{${varName}}}.`);
    }
  }
}

export function getDefaultTemplate(kind: CommunicationKind): { subject: string; body: string; ctaLabel?: string } {
  switch (kind) {
    case 'invitation':
      return {
        subject: '{{coupleNames}} — you are warmly invited',
        body: 'Dear {{salutation}},\n\nWe would be honored to celebrate our wedding with you on {{weddingDate}} in {{weddingCity}}.\n\nPlease open your personal invitation and let us know if you can join us by {{rsvpDeadline}}.\n\nOpen your invitation: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'Open Your Invitation',
      };
    case 'invitation_reminder':
      return {
        subject: '{{coupleNames}} — your invitation is waiting',
        body: 'Dear {{salutation}},\n\nWe sent your invitation to our wedding on {{weddingDate}} in {{weddingCity}}, and wanted to make sure it reached you.\n\nYou can open it here: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'Open Your Invitation',
      };
    case 'rsvp_deadline':
      return {
        subject: 'A gentle reminder to RSVP by {{rsvpDeadline}}',
        body: 'Dear {{salutation}},\n\nWe are finalizing arrangements for our celebration in {{weddingCity}} and would love to know if you can join us. Please reply by {{rsvpDeadline}}.\n\nRSVP here: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'Respond to Invitation',
      };
    case 'rsvp_confirmation':
      return {
        subject: 'RSVP received — {{coupleNames}}',
        body: 'Dear {{salutation}},\n\nThank you for responding to our wedding invitation for {{weddingDate}} in {{weddingCity}}.\n\nSummary: {{rsvpSummary}}\n\nYou can review or update your response anytime before {{rsvpDeadline}}: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'View Your Response',
      };
    case 'rsvp_update':
      return {
        subject: 'RSVP updated — {{coupleNames}}',
        body: 'Dear {{salutation}},\n\nYour updated wedding RSVP has been saved.\n\nUpdated summary: {{rsvpSummary}}\n\nReview your details here: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'View Updated Response',
      };
    case 'wedding_week':
      return {
        subject: 'This week: {{coupleNames}} in {{weddingCity}}',
        body: 'Dear {{salutation}},\n\nWe cannot wait to welcome you on {{weddingDate}} in {{weddingCity}}!\n\n{{announcementNote}}\n\nAll schedule and travel details: {{invitationLink}}\n\nSee you very soon,\n{{coupleNames}}',
        ctaLabel: 'View Wedding Details',
      };
    case 'announcement':
      return {
        subject: 'An update from {{coupleNames}}',
        body: 'Dear {{salutation}},\n\n{{announcementNote}}\n\nView your wedding page: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'Visit Wedding Website',
      };
    case 'schedule_update':
      return {
        subject: 'Schedule update — {{coupleNames}}',
        body: 'Dear {{salutation}},\n\nWe have shared a brief schedule update for our wedding on {{weddingDate}} in {{weddingCity}}.\n\n{{announcementNote}}\n\nView the latest timeline: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'View Updated Schedule',
      };
    case 'venue_update':
      return {
        subject: 'Venue & travel update — {{coupleNames}}',
        body: 'Dear {{salutation}},\n\nHere is an important venue and travel note for our celebration in {{weddingCity}}.\n\n{{announcementNote}}\n\nFull directions and details: {{invitationLink}}\n\nWith love,\n{{coupleNames}}',
        ctaLabel: 'View Venue Details',
      };
    case 'thank_you':
      return {
        subject: 'Thank you — {{coupleNames}}',
        body: 'Dear {{salutation}},\n\nThank you from the bottom of our hearts for celebrating with us and sharing in our joy.\n\n{{announcementNote}}\n\nWith love and gratitude,\n{{coupleNames}}',
      };
    case 'owner_rsvp_alert':
      return {
        subject: 'New wedding RSVP activity — {{coupleNames}}',
        body: 'Hello {{salutation}},\n\nA household has submitted or updated their RSVP ({{rsvpSummary}}).\n\nSign in to your planning dashboard to review the details: {{dashboardLink}}',
        ctaLabel: 'Open Planning Dashboard',
      };
  }
}

function substituteVariables(template: string, vars: TemplateVariables, preservePlaceholders = false): string {
  assertAllowedTemplateVariables(template);
  const map: Record<string, string> = {
    salutation: vars.salutation,
    coupleNames: vars.coupleNames,
    weddingCity: vars.weddingCity,
    weddingDate: vars.weddingDate,
    rsvpDeadline: vars.rsvpDeadline,
    invitationLink: vars.invitationLink ?? (preservePlaceholders ? '{{invitationLink}}' : ''),
    contactName: vars.contactName ?? '',
    rsvpSummary: vars.rsvpSummary ?? '',
    announcementNote: vars.announcementNote ?? '',
    dashboardLink: vars.dashboardLink ?? (preservePlaceholders ? '{{dashboardLink}}' : ''),
  };

  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    if (preservePlaceholders && (key === 'salutation' || key === 'invitationLink')) {
      return `{{${key}}}`;
    }
    return map[key] ?? '';
  });
}

export function renderBrandedEmail(params: {
  kind: CommunicationKind;
  variables: TemplateVariables;
  customSubject?: string;
  customBody?: string;
  preservePreviewPlaceholders?: boolean;
  localTestNotice?: boolean;
}): RenderedEmailContent {
  const defaults = getDefaultTemplate(params.kind);
  const rawSubjectTpl = params.customSubject?.trim() || defaults.subject;
  const rawBodyTpl = params.customBody?.trim() || defaults.body;

  assertAllowedTemplateVariables(rawSubjectTpl);
  assertAllowedTemplateVariables(rawBodyTpl);

  const safeInvLink = params.preservePreviewPlaceholders
    ? undefined
    : validateSafeEmailUrl(params.variables.invitationLink);
  const safeDashLink = params.preservePreviewPlaceholders
    ? undefined
    : validateSafeEmailUrl(params.variables.dashboardLink);

  const vars: TemplateVariables = {
    ...params.variables,
    ...(safeInvLink ? { invitationLink: safeInvLink } : {}),
    ...(safeDashLink ? { dashboardLink: safeDashLink } : {}),
  };

  const subject = sanitizeEmailHeader(
    substituteVariables(rawSubjectTpl, vars, params.preservePreviewPlaceholders),
    240,
  );
  if (!subject) {
    throw Errors.validation('Rendered email subject cannot be empty.');
  }

  const bodyLines = substituteVariables(rawBodyTpl, vars, params.preservePreviewPlaceholders)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const ctaUrl = safeInvLink ?? safeDashLink;
  const plainTextCta =
    ctaUrl && !bodyLines.includes(ctaUrl)
      ? `\n\n${defaults.ctaLabel ?? 'Open link'}: ${ctaUrl}`
      : '';

  const textFooter = params.localTestNotice
    ? '\n\n---\nCaptured locally via Mailpit for development testing (not delivered externally).'
    : '\n\n---\nSent via your wedding planning studio.';

  const textBody = `${bodyLines}${plainTextCta}${textFooter}`;

  // Convert plain paragraphs into safe escaped HTML paragraphs (NEVER injecting raw HTML)
  const paragraphsHtml = bodyLines
    .split(/\n\n+/)
    .map((para) => {
      const escaped = escapeHtml(para).replace(/\n/g, '<br />');
      return `<p style="margin:0 0 16px 0;color:#2B2523;font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:1.65;">${escaped}</p>`;
    })
    .join('');

  const ctaHtml =
    ctaUrl && defaults.ctaLabel
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0;">
          <tr>
            <td style="border-radius:4px;background-color:#5C1F2B;">
              <a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#F7F3EC;text-decoration:none;">
                ${escapeHtml(defaults.ctaLabel)}
              </a>
            </td>
          </tr>
        </table>`
      : '';

  const footerNote = params.localTestNotice
    ? 'Captured locally via Mailpit for development testing &mdash; no external email was sent.'
    : 'This private wedding communication was sent specifically to your household.';

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#EFE9DF;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#EFE9DF;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#F7F3EC;border:1px solid #DFD5C7;border-radius:6px;">
          <tr>
            <td style="padding:32px 36px 20px 36px;border-bottom:1px solid #E6DDD0;text-align:center;">
              <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:400;letter-spacing:0.04em;color:#5C1F2B;">
                ${escapeHtml(vars.coupleNames)}
              </p>
              <p style="margin:6px 0 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#7A6F68;">
                ${escapeHtml(vars.weddingCity)}${vars.weddingDate ? ` &middot; ${escapeHtml(vars.weddingDate)}` : ''}
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px 24px 36px;">
              ${paragraphsHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 36px 26px 36px;border-top:1px solid #E6DDD0;text-align:center;">
              <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#7A6F68;">
                ${footerNote}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  if (new TextEncoder().encode(htmlBody).byteLength > MAX_RENDERED_HTML_BYTES) {
    throw Errors.validation('Rendered email content exceeds maximum allowed size (32 KB).');
  }

  return { subject, textBody, htmlBody };
}
