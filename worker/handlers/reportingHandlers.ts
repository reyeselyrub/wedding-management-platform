import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { zodFieldErrors } from '../schemas/common';
import {
  activityQuerySchema,
  exportQuerySchema,
  exportReportKeySchema,
  importCommitRequestSchema,
  importPreviewRequestSchema,
  listImportsQuerySchema,
} from '../schemas/reporting';
import { getEnrichedDashboardOverview, listDashboardActivity } from '../services/analyticsService';
import {
  commitGuestImport,
  generateAuthorizedExport,
  getAuthorizedExportCatalog,
  IMPORT_TEMPLATE_CSV,
  listGuestImportHistory,
  previewGuestImport,
} from '../services/importExportService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createGetImportTemplateHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();

    return new Response('\uFEFF' + IMPORT_TEMPLATE_CSV, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="guest-import-template.csv"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };
}

export function createPreviewGuestImportHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = importPreviewRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid guest import preview payload.', zodFieldErrors(parsed.error.issues));
    }

    const preview = await previewGuestImport(config, auth.principal, parsed.data);
    return c.json(preview, 200);
  };
}

export function createCommitGuestImportHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = importCommitRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid guest import commit payload.', zodFieldErrors(parsed.error.issues));
    }

    const idempotencyHeader = c.req.header('Idempotency-Key') ?? undefined;
    const result = await commitGuestImport(
      config,
      auth.principal,
      parsed.data,
      idempotencyHeader,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(result, result.idempotentReplay ? 200 : 201);
  };
}

export function createListGuestImportsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listImportsQuerySchema.safeParse({
      limit: url.searchParams.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid import history query parameters.', zodFieldErrors(parsed.error.issues));
    }

    const items = await listGuestImportHistory(config, auth.principal, parsed.data.limit);
    return c.json(items, 200);
  };
}

export function createGetExportCatalogHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();

    const catalog = getAuthorizedExportCatalog(auth.principal);
    return c.json({ reports: catalog }, 200);
  };
}

export function createGenerateExportHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const reportKeyParsed = exportReportKeySchema.safeParse(c.req.param('reportKey'));
    if (!reportKeyParsed.success) {
      throw Errors.notFound('Requested export report type is not supported.');
    }

    const url = new URL(c.req.url);
    const queryParsed = exportQuerySchema.safeParse({
      format: url.searchParams.get('format') ?? undefined,
      rsvpStatus: url.searchParams.get('rsvpStatus') ?? undefined,
      invitationStatus: url.searchParams.get('invitationStatus') ?? undefined,
      householdId: url.searchParams.get('householdId') ?? undefined,
      mealOptionId: url.searchParams.get('mealOptionId') ?? undefined,
      tableId: url.searchParams.get('tableId') ?? undefined,
      songStatus: url.searchParams.get('songStatus') ?? undefined,
      groupTag: url.searchParams.get('groupTag') ?? undefined,
    });
    if (!queryParsed.success) {
      throw Errors.validation('Invalid export filter parameters.', zodFieldErrors(queryParsed.error.issues));
    }

    const result = await generateAuthorizedExport(
      config,
      auth.principal,
      reportKeyParsed.data,
      queryParsed.data,
      c.get('requestId'),
      c.get('logger'),
    );

    if (queryParsed.data.format === 'csv') {
      return new Response(result.csvText ?? '', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${result.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Export-Row-Count': String(result.rowCount),
          'X-Export-Report': result.reportKey,
        },
      });
    }

    return c.json(
      {
        reportKey: result.reportKey,
        title: result.title,
        sheetName: result.sheetName,
        filename: result.filename,
        headers: result.headers,
        rows: result.rows,
        rowCount: result.rowCount,
        generatedAt: result.generatedAt,
        timeZone: result.timeZone,
        consistency: result.consistency,
      },
      200,
    );
  };
}

export function createEnrichedDashboardOverviewHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const overview = await getEnrichedDashboardOverview(config, auth.principal);
    return c.json(overview, 200);
  };
}

export function createListDashboardActivityHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = activityQuerySchema.safeParse({
      limit: url.searchParams.get('limit') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid activity filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const events = await listDashboardActivity(config, auth.principal, parsed.data);
    return c.json(events, 200);
  };
}
