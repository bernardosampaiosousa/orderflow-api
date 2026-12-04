import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';

export type LogWriter = (entry: Record<string, unknown>) => void;

const writeJson: LogWriter = entry => console.log(JSON.stringify(entry));

export function requestLogging(write: LogWriter = writeJson): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    res.setHeader('X-Request-Id', requestId);

    // Log completion (or a disconnected client) once. Avoid raw URLs,
    // headers, tokens and body fields, which may contain personal data.
    let recorded = false;
    const complete = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      write({
        event: 'http_request',
        requestId,
        method: req.method,
        status: aborted ? null : res.statusCode,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        aborted,
      });
    };
    res.once('finish', () => complete(false));
    res.once('close', () => complete(!res.writableFinished));
    next();
  };
}
