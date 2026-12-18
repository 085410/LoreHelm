import { once } from 'node:events';
import { Router } from 'express';
import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { tenantStorage } from '@lorehelm/data-schemas';
import { resolveIanaTimezone } from '@lorehelm/data-provider';
import type { Request, Response, RequestHandler } from 'express';
import type { IntegrationIdentity, IntegrationService } from './service';
import { IntegrationError, integrationFailure } from './errors';
import { integrationAccessSchema, integrationCors } from './access';

const id = z.string().uuid();
const externalUser = z.string().trim().min(1).max(200);
const createSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    agentId: z.string().min(1).max(200),
    timezone: z
      .string()
      .trim()
      .max(80)
      .regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/)
      .refine((value) => value === 'UTC' || resolveIanaTimezone(value) === value)
      .optional(),
    requestsPerMinute: z.number().int().min(1).max(120).default(20),
    maxConcurrent: z.number().int().min(1).max(4).default(2),
  })
  .merge(integrationAccessSchema)
  .strict();
const chatSchema = z
  .object({
    externalUserId: externalUser.optional(),
    requestId: z.string().min(1).max(128),
    sessionId: id.optional(),
    message: z.string().trim().min(1).max(32000),
    stream: z.boolean().default(true),
  })
  .strict();
function parameter(req: Request, name: string) {
  return id.parse(req.params[name]);
}
function failure(res: Response, error: unknown) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const safe =
    error instanceof z.ZodError
      ? new IntegrationError('INTEGRATION_INVALID_INPUT', 400, '请求字段或格式不正确。')
      : integrationFailure(error);
  res
    .status(safe.status)
    .json({ code: safe.code, message: safe.message, current: safe.current, limit: safe.limit });
}
export function createIntegrationRouter(
  service: IntegrationService,
  deps: {
    authenticate: RequestHandler;
    config: RequestHandler;
    download: (req: Request, res: Response, fileId: string) => Promise<void>;
  },
): Router {
  const router = Router();
  const publicRouter = Router({ mergeParams: true });
  function external(
    handler: (
      req: Request,
      res: Response,
      identity: IntegrationIdentity,
      externalUserId: string,
    ) => Promise<void>,
  ): RequestHandler {
    return async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      try {
        const identity = await service.authenticate(req, parameter(req, 'channelId'));
        if (identity.channel.accessMode === 'allowlist') integrationCors(req, res);
        if (
          req.query.externalUserId &&
          req.body?.externalUserId &&
          req.query.externalUserId !== req.body.externalUserId
        )
          throw new IntegrationError('INTEGRATION_INVALID_INPUT', 400, '用户编号不一致。');
        const externalUserId = externalUser.parse(
          req.query.externalUserId ?? req.body?.externalUserId,
        );
        await tenantStorage.run(
          {
            tenantId: identity.channel.tenantId,
            userId: identity.channel.ownerUserId,
            integrationExecution: true,
          },
          async () => {
            req.user = identity.user;
            await handler(req, res, identity, externalUserId);
          },
        );
      } catch (error) {
        failure(res, error);
      }
    };
  }
  publicRouter.options(/.*/, async (req, res) => {
    try {
      const identity = await service.authenticate(req, parameter(req, 'channelId'));
      if (identity.channel.accessMode !== 'allowlist')
        throw new IntegrationError('INTEGRATION_ORIGIN_DENIED', 403, '请通过已配置的来源访问。');
      integrationCors(req, res);
      res.status(204).end();
    } catch (error) {
      failure(res, error);
    }
  });
  async function stream(
    req: Request,
    res: Response,
    identity: IntegrationIdentity,
    externalUserId: string,
    runId: string,
    after: number,
  ) {
    await service.run(identity, externalUserId, runId);
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-cache, no-store, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.flushHeaders();
    const connection = new AbortController();
    const close = () => connection.abort();
    res.on('close', close);
    let lastPing = Date.now();
    let nextKeyCheck = Date.now() + 1000;
    const write = async (frame: string) => {
      if (!res.write(frame)) await once(res, 'drain', { signal: connection.signal });
    };
    try {
      while (!connection.signal.aborted) {
        if (Date.now() >= nextKeyCheck) {
          await service.authenticate(req, identity.channel.id);
          nextKeyCheck = Date.now() + 1000;
        }
        const events = await service.events(identity, externalUserId, runId, after);
        for (const event of events) {
          if (connection.signal.aborted) return;
          await write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
          after = event.seq;
          if (event.type === 'end' || event.type === 'error') {
            res.end();
            return;
          }
        }
        const current = await service.run(identity, externalUserId, runId);
        if (events.length === 0 && !['pending', 'running'].includes(current.status)) {
          res.end();
          return;
        }
        if (Date.now() - lastPing > 15000) {
          res.write(': ping\n\n');
          lastPing = Date.now();
        }
        await delay(300, undefined, { signal: connection.signal });
      }
    } catch (error) {
      if (!connection.signal.aborted) {
        const safe = integrationFailure(error);
        res.write(
          `data: ${JSON.stringify({ type: 'error', code: safe.code, message: safe.message, runId })}\n\n`,
        );
        res.end();
      }
    } finally {
      res.off('close', close);
    }
  }
  publicRouter.post(
    ['/chat', '/sessions/:sessionId/messages'],
    external(async (req, res, identity, externalUserId) => {
      const parsed = chatSchema.parse(req.body);
      const sessionId = req.params.sessionId ? parameter(req, 'sessionId') : parsed.sessionId;
      if (parsed.sessionId && sessionId !== parsed.sessionId)
        throw new IntegrationError('INTEGRATION_INVALID_INPUT', 400, '会话编号不一致。');
      const input = { ...parsed, externalUserId, sessionId };
      await new Promise<void>((resolve, reject) => {
        deps.config(req, res, (error) => (error ? reject(error) : resolve()));
      });
      const current = await service.start(req, identity, input);
      if (input.stream) {
        await stream(req, res, identity, externalUserId, current.id, 0);
        return;
      }
      res.status(202).json(current);
    }),
  );
  publicRouter.post(
    '/sessions',
    external(async (req, res, identity, externalUserId) => {
      const input = z
        .object({
          externalUserId: externalUser.optional(),
          requestId: z.string().trim().min(1).max(128),
          title: z.string().trim().min(1).max(100).default('新对话'),
        })
        .strict()
        .parse(req.body);
      res
        .status(201)
        .json(
          await service.newSession(req, identity, externalUserId, input.requestId, input.title),
        );
    }),
  );
  publicRouter.get(
    '/sessions',
    external(async (req, res, identity, externalUserId) => {
      const before = z.string().min(1).max(300).optional().parse(req.query.before);
      res.json(await service.externalSessions(identity, externalUserId, before));
    }),
  );
  publicRouter.patch(
    '/sessions/:sessionId',
    external(async (req, res, identity, externalUserId) => {
      const input = z
        .object({
          externalUserId: externalUser.optional(),
          title: z.string().trim().min(1).max(100),
        })
        .strict()
        .parse(req.body);
      res.json(
        await service.renameSession(
          identity,
          externalUserId,
          parameter(req, 'sessionId'),
          input.title,
        ),
      );
    }),
  );
  publicRouter.delete(
    '/sessions/:sessionId',
    external(async (req, res, identity, externalUserId) => {
      z.object({ externalUserId: externalUser.optional() })
        .strict()
        .parse(req.body ?? {});
      await service.deleteExternalSession(identity, externalUserId, parameter(req, 'sessionId'));
      res.status(204).end();
    }),
  );
  publicRouter.get(
    '/runs/:runId',
    external(async (req, res, identity, externalUserId) => {
      res.json(
        service.publicRun(await service.run(identity, externalUserId, parameter(req, 'runId'))),
      );
    }),
  );
  publicRouter.get(
    '/runs/:runId/events',
    external(async (req, res, identity, externalUserId) => {
      const after = z.coerce
        .number()
        .int()
        .min(0)
        .max(Number.MAX_SAFE_INTEGER)
        .parse(req.query.after ?? req.headers['last-event-id'] ?? 0);
      await stream(req, res, identity, externalUserId, parameter(req, 'runId'), after);
    }),
  );
  publicRouter.post(
    '/runs/:runId/stop',
    external(async (req, res, identity, externalUserId) => {
      z.object({ externalUserId: externalUser.optional() }).strict().parse(req.body);
      res.json(await service.stop(identity, externalUserId, parameter(req, 'runId')));
    }),
  );
  publicRouter.get(
    '/sessions/:sessionId',
    external(async (req, res, identity, externalUserId) => {
      const before = z
        .string()
        .regex(/^[a-f\d]{24}$/)
        .optional()
        .parse(req.query.before);
      res.json(
        await service.history(identity, externalUserId, parameter(req, 'sessionId'), before),
      );
    }),
  );
  publicRouter.get(
    '/runs/:runId/tables/:tableId',
    external(async (req, res, identity, externalUserId) => {
      const offset = z.coerce
        .number()
        .int()
        .min(0)
        .max(10_000_000)
        .parse(req.query.offset ?? 0);
      const page = await service.table(
        identity,
        externalUserId,
        parameter(req, 'runId'),
        parameter(req, 'tableId'),
        String(offset),
      );
      if (!page)
        throw new IntegrationError('INTEGRATION_TABLE_NOT_FOUND', 404, '明细表不存在或已过期。');
      res.json(page);
    }),
  );
  publicRouter.get(
    '/runs/:runId/files/:fileId',
    external(async (req, res, identity, externalUserId) => {
      const fileId = z.string().min(1).max(200).parse(req.params.fileId);
      await service.file(identity, externalUserId, parameter(req, 'runId'), fileId);
      await deps.download(req, res, fileId);
    }),
  );
  router.use('/v1/:channelId', publicRouter);
  router.use(deps.authenticate);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  function management(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
    return async (req, res) => {
      try {
        await handler(req, res);
      } catch (error) {
        failure(res, error);
      }
    };
  }
  router.get(
    '/eligible-agents',
    management(async (req, res) => {
      res.json({ agents: await service.listEligibleAgents(req) });
    }),
  );
  router.get(
    '/',
    management(async (req, res) => {
      const before = z
        .string()
        .regex(/^[a-f\d]{24}$/)
        .optional()
        .parse(req.query.before);
      res.json(await service.list(req, before));
    }),
  );
  router.post(
    '/',
    management(async (req, res) => {
      res.status(201).json(await service.create(req, createSchema.parse(req.body)));
    }),
  );
  router.patch(
    '/:channelId',
    management(async (req, res) => {
      res.json(
        await service.configure(req, parameter(req, 'channelId'), createSchema.parse(req.body)),
      );
    }),
  );
  router.post(
    '/:channelId/:action',
    management(async (req, res) => {
      z.object({})
        .strict()
        .parse(req.body ?? {});
      const action = z.enum(['enable', 'disable', 'rotate', 'publish']).parse(req.params.action);
      res.json(await service.update(req, parameter(req, 'channelId'), action));
    }),
  );
  router.get(
    '/:channelId/sessions',
    management(async (req, res) => {
      const before = z
        .string()
        .regex(/^[a-f\d]{24}$/)
        .optional()
        .parse(req.query.before);
      const externalUserId = externalUser.optional().parse(req.query.externalUserId);
      res.json(await service.sessions(req, parameter(req, 'channelId'), before, externalUserId));
    }),
  );
  router.delete(
    '/:channelId/sessions/:sessionId',
    management(async (req, res) => {
      await service.deleteSession(req, parameter(req, 'channelId'), parameter(req, 'sessionId'));
      res.status(204).end();
    }),
  );
  return router;
}
