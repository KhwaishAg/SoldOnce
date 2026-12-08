import { JsonLogger } from '../../src/common/json-logger';
import { runWithContext, setOrderId } from '../../src/common/request-context';

describe('JsonLogger', () => {
  it('writes one JSON line with replica, correlation id and order id', () => {
    const lines: string[] = [];
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    const logger = new JsonLogger('R2');
    runWithContext({ correlationId: 'c-1' }, () => {
      setOrderId('o-9');
      logger.log('charged', 'SagaRunner');
    });
    spy.mockRestore();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      level: 'info',
      replica: 'R2',
      context: 'SagaRunner',
      correlationId: 'c-1',
      orderId: 'o-9',
      msg: 'charged',
    });
  });

  it('sends errors to stderr and works outside any request', () => {
    const lines: string[] = [];
    const spy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    new JsonLogger('R1').error(new Error('boom'));
    spy.mockRestore();
    expect(JSON.parse(lines[0])).toMatchObject({ level: 'error', msg: 'boom', replica: 'R1' });
    expect(JSON.parse(lines[0]).correlationId).toBeUndefined();
  });
});
