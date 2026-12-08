import { LoggerService } from '@nestjs/common';
import { currentContext } from './request-context';

type Level = 'error' | 'warn' | 'info' | 'debug' | 'verbose';

/**
 * NFR-9: one JSON object per line, with the time, level, replica, correlation id and order id
 * when they are known. Machines can filter it; people can still read it.
 */
export class JsonLogger implements LoggerService {
  constructor(private readonly replica: string) {}

  log(message: unknown, ...rest: unknown[]) {
    this.write('info', message, rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write('error', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.write('verbose', message, rest);
  }

  private write(level: Level, message: unknown, rest: unknown[]) {
    // Nest passes the logger's context (class name) as the last argument.
    const context =
      typeof rest[rest.length - 1] === 'string' ? (rest[rest.length - 1] as string) : undefined;
    const ctx = currentContext();
    const line = {
      time: new Date().toISOString(),
      level,
      replica: this.replica,
      context,
      correlationId: ctx?.correlationId,
      orderId: ctx?.orderId,
      msg: message instanceof Error ? message.message : message,
    };
    (level === 'error' ? process.stderr : process.stdout).write(`${JSON.stringify(line)}\n`);
  }
}
