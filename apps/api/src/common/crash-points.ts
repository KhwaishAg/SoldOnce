import { Logger } from '@nestjs/common';
import { loadConfig } from './config';

/** FR-11: the saga steps at which a test can kill this process. */
export type CrashPoint =
  | 'AFTER_SAGA_CREATED'
  | 'AFTER_PAYMENT_CALL'
  | 'AFTER_PAID'
  | 'AFTER_HOLDS_MOVED'
  | 'BEFORE_CONFIRM_COMMIT'
  | 'DURING_COMPENSATION';

const config = loadConfig();
const logger = new Logger('CrashPoint');

/**
 * Kills this process with SIGKILL if CRASH_AT names this point. Active only when TEST_MODE=true;
 * in normal running it does nothing. SIGKILL means no cleanup runs, exactly like `kill -9`.
 */
export function crashPoint(point: CrashPoint): void {
  if (!config.testMode || config.crashAt !== point) return;
  logger.warn(`CRASH_AT=${point}: killing replica ${config.replicaId} now`);
  process.kill(process.pid, 'SIGKILL');
}
