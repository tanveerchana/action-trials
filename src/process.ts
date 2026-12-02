import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Supervise one trusted worker and accept its report only after a clean exit. */
export function executeWorker<Result>(
  worker: URL,
  args: string[],
  timeoutMs: number,
  readMessage: (message: unknown) => Result | undefined,
): Promise<Result> {
  return new Promise((fulfill, reject) => {
    const child = fork(fileURLToPath(worker), args, { silent: true });
    let result: Result | undefined;
    let outputBytes = 0;
    let failed = false;
    const stop = (message: string) => {
      failed = true;
      child.kill('SIGKILL');
      reject(new Error(message));
    };
    const timer = setTimeout(
      () => stop('Task exceeded its deadline; no passing report was produced'),
      timeoutMs,
    );
    const interrupt = () => stop('Task interrupted; no passing report was produced');
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > 1024 * 1024) stop('Task output exceeded 1 MiB');
      });
    child.on('message', (message: unknown) => {
      result = readMessage(message) ?? result;
    });
    child.on('error', () => stop('Could not start worker process'));
    child.on('close', (code) => {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
      if (failed) return;
      if (code !== 0 || !result)
        reject(
          new Error('Task could not complete. Check the target, dependencies and definitions.'),
        );
      else fulfill(result);
    });
  });
}
