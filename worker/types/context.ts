import type { AuthContext } from '../auth/types';
import type { WorkerBindings, WorkerConfig } from '../config/env';
import type { Logger } from '../logging/logger';

export interface WorkerVariables {
  requestId: string;
  config: WorkerConfig | null;
  configErrorIssues: readonly string[] | null;
  logger: Logger;
  auth: AuthContext;
  parsedJsonBody?: unknown;
}

export interface WorkerAppEnv {
  Bindings: WorkerBindings;
  Variables: WorkerVariables;
}
