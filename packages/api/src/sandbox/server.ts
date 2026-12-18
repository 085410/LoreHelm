import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { sandboxBinding, sandboxStart, sandboxCall } from './contract';
import type { SkillDockerDriver } from './driver';

export function createSkillExecutorApp(driver: SkillDockerDriver, token: string): express.Express {
  if (token.length < 32) throw new Error('SANDBOX_AUTH_NOT_CONFIGURED');
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const provided = Buffer.from(req.headers.authorization ?? '');
    const wanted = Buffer.from('Bearer ' + token);
    if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
      res.sendStatus(401);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '80mb' }));
  app.get('/v1/health', (req, res) => {
    const health = driver.health(req.query.refresh === '1');
    res.json({
      ...health,
      dependencies: { ...health.dependencies, 'lorehelm-controller-pptx': '1' },
    });
  });
  app.post('/v1/jobs', async (req, res) => {
    let input: ReturnType<typeof sandboxStart.parse> | undefined;
    const close = () => {
      if (!res.writableEnded && input)
        void driver.cancel(input.jobId, input.binding).catch(() => undefined);
    };
    res.on('close', close);
    try {
      input = sandboxStart.parse(req.body);
      await driver.create(input);
      if (res.destroyed) await driver.cancel(input.jobId, input.binding);
      else res.status(201).json({ jobId: input.jobId });
    } catch (error) {
      if (res.destroyed) return;
      res.status(409).json({
        error:
          error instanceof Error && /^SANDBOX_[A-Z_]+$/.test(error.message)
            ? error.message
            : 'SANDBOX_INPUT_INVALID',
      });
    } finally {
      res.off('close', close);
    }
  });
  app.post('/v1/jobs/:id/execute', async (req, res) => {
    const controller = new AbortController();
    const close = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', close);
    try {
      res.json(await driver.execute(req.params.id, sandboxCall.parse(req.body), controller.signal));
    } catch (error) {
      if (!res.destroyed)
        res.status(409).json({
          error:
            error instanceof Error && /^SANDBOX_[A-Z_]+$/.test(error.message)
              ? error.message
              : 'SANDBOX_EXECUTION_FAILED',
        });
    } finally {
      res.off('close', close);
    }
  });
  app.delete('/v1/jobs/:id', async (req, res) => {
    try {
      await driver.cancel(req.params.id, sandboxBinding.parse(req.body));
      res.sendStatus(204);
    } catch {
      res.status(404).json({ error: 'SANDBOX_JOB_NOT_FOUND' });
    }
  });
  app.use(
    (
      _error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(400).json({ error: 'SANDBOX_INPUT_INVALID' });
    },
  );
  return app;
}
