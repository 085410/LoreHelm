import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getTenantId, logger, tenantStorage } from '@lorehelm/data-schemas';
import { automationInputSchema } from '@lorehelm/data-provider';
import type { Request, RequestHandler, Response } from 'express';
import type { IUser } from '@lorehelm/data-schemas';
import type {
  AutomationInput,
  AutomationResult,
  AutomationSchedule,
  AutomationTask,
} from '@lorehelm/data-provider';

type Owner = { tenantId: string; userId: string };
type Task = AutomationInput &
  Owner & {
    id: string;
    enabled: boolean;
    nextRunAt: Date | null;
    lease?: { id: string; expiresAt: Date };
    lastRun?: AutomationResult;
  };
type Dependencies = {
  mongoose: typeof import('mongoose');
  auth: RequestHandler;
  validate: (user: IUser, input: AutomationInput) => Promise<void>;
  resolveOwner: (owner: Owner) => Promise<IUser>;
  execute: (
    task: AutomationInput & Owner,
    run: {
      user: IUser;
      id: string;
      signal: AbortSignal;
      guard: () => Promise<void>;
    },
  ) => Promise<string>;
};

const HOUR = 3_600_000;
const SHANGHAI_OFFSET = 8 * HOUR;
const RUN_TIMEOUT = 10 * 60_000;
const MAX_ACTIVE_RUNS = 2;

export class AutomationError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
  }
}

export function nextAutomationRun(schedule: AutomationSchedule, now: Date): Date {
  const local = new Date(now.valueOf() + SHANGHAI_OFFSET);
  if (schedule.frequency === 'hourly') {
    local.setUTCMinutes(0, 0, 0);
    local.setUTCHours(local.getUTCHours() + 1);
  } else {
    local.setUTCHours(schedule.hour, 0, 0, 0);
    if (schedule.frequency === 'daily') {
      if (local.valueOf() <= now.valueOf() + SHANGHAI_OFFSET)
        local.setUTCDate(local.getUTCDate() + 1);
    } else {
      const days = (schedule.weekday - local.getUTCDay() + 7) % 7;
      local.setUTCDate(local.getUTCDate() + days);
      if (local.valueOf() <= now.valueOf() + SHANGHAI_OFFSET)
        local.setUTCDate(local.getUTCDate() + 7);
    }
  }
  return new Date(local.valueOf() - SHANGHAI_OFFSET);
}

function publicTask(task: Task): AutomationTask {
  const { tenantId: _tenant, userId: _user, lease, nextRunAt, ...visible } = task;
  return {
    ...visible,
    running: Boolean(lease && lease.expiresAt.valueOf() > Date.now()),
    nextRunAt: nextRunAt?.toISOString() ?? null,
  };
}

function ownerOf(user?: IUser): Owner {
  if (!user?.id || !user.tenantId || getTenantId() !== user.tenantId) {
    throw new AutomationError('AUTOMATION_FORBIDDEN', 403);
  }
  return { userId: user.id, tenantId: user.tenantId };
}

function codeOf(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z_0-9]{2,80}$/.test(code)
    ? code
    : 'AUTOMATION_EXECUTION_FAILED';
}

export function createAutomationService(deps: Dependencies): {
  router: ReturnType<typeof Router>;
  tick: (now?: Date, shutdown?: AbortSignal) => Promise<void>;
  start: () => () => void;
} {
  const collection = () => deps.mongoose.connection.db!.collection<Task>('automationtasks');
  const router = Router();
  let index: Promise<unknown> | undefined;
  const ready = () =>
    (index ??= Promise.all([
      collection().createIndex({ tenantId: 1, userId: 1, id: 1 }, { unique: true }),
      collection().createIndex({ enabled: 1, nextRunAt: 1 }),
    ]).catch((error) => {
      index = undefined;
      throw error;
    }));
  const handle =
    (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        await ready();
        await fn(req, res);
      } catch (error) {
        if (error instanceof AutomationError) {
          res.status(error.status).json({ code: error.code });
        } else if (error instanceof z.ZodError) {
          res.status(400).json({ code: 'AUTOMATION_INVALID_INPUT' });
        } else {
          logger.error('[Automation] Request failed', { code: codeOf(error) });
          res.status(500).json({ code: 'AUTOMATION_REQUEST_FAILED' });
        }
      }
    };
  router.use(deps.auth);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get(
    '/',
    handle(async (req, res) => {
      const records = await collection()
        .find(ownerOf(req.user as IUser))
        .sort({ _id: -1 })
        .toArray();
      res.json(records.map(({ _id, ...task }) => publicTask(task)));
    }),
  );
  router.post(
    '/',
    handle(async (req, res) => {
      const user = req.user as IUser;
      const owner = ownerOf(user);
      const input = automationInputSchema.parse(req.body);
      await deps.validate(user, input);
      const task: Task = {
        ...owner,
        ...input,
        serverIds: [...new Set(input.serverIds)],
        fileIds: [...new Set(input.fileIds)],
        id: randomUUID(),
        enabled: true,
        nextRunAt: nextAutomationRun(input.schedule, new Date()),
      };
      await collection().insertOne({ ...task });
      res.status(201).json(publicTask(task));
    }),
  );
  router.patch(
    '/:id',
    handle(async (req, res) => {
      const owner = ownerOf(req.user as IUser);
      const id = z.string().uuid().parse(req.params.id);
      const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
      const previous = await collection().findOne({ ...owner, id });
      if (!previous) throw new AutomationError('AUTOMATION_NOT_FOUND', 404);
      if (previous.enabled === enabled) {
        const { _id, ...task } = previous;
        res.json(publicTask(task));
        return;
      }
      const task = await collection().findOneAndUpdate(
        { ...owner, id, enabled: previous.enabled },
        {
          $set: {
            enabled,
            nextRunAt: enabled ? nextAutomationRun(previous.schedule, new Date()) : null,
          },
        },
        { returnDocument: 'after' },
      );
      if (!task) throw new AutomationError('AUTOMATION_CHANGED', 409);
      const { _id, ...record } = task;
      res.json(publicTask(record));
    }),
  );
  router.delete(
    '/:id',
    handle(async (req, res) => {
      const owner = ownerOf(req.user as IUser);
      const id = z.string().uuid().parse(req.params.id);
      const result = await collection().deleteOne({ ...owner, id });
      if (!result.deletedCount) throw new AutomationError('AUTOMATION_NOT_FOUND', 404);
      res.status(204).end();
    }),
  );

  const tick = async (now = new Date(), shutdown?: AbortSignal) => {
    await ready();
    const expired = { 'lease.expiresAt': { $lte: now } };
    await collection().updateMany(expired, {
      $unset: { lease: '' },
      $set: {
        lastRun: { status: 'failed', at: now.toISOString(), code: 'AUTOMATION_INTERRUPTED' },
      },
    });
    const due = { enabled: true, nextRunAt: { $lte: now }, lease: { $exists: false } };
    const next = await collection().findOne(due, { sort: { nextRunAt: 1 } });
    if (!next || shutdown?.aborted) return;
    const id = randomUUID();
    const owner = { tenantId: next.tenantId, userId: next.userId };
    const filter = { ...owner, id: next.id, 'lease.id': id };
    const claim = await collection().findOneAndUpdate(
      { ...due, ...owner, id: next.id, nextRunAt: next.nextRunAt },
      {
        $set: {
          lease: { id, expiresAt: new Date(now.valueOf() + RUN_TIMEOUT + 60_000) },
          nextRunAt: nextAutomationRun(next.schedule, now),
        },
      },
      { returnDocument: 'after' },
    );
    if (!claim) return;
    const timeout = AbortSignal.timeout(RUN_TIMEOUT);
    const signal = shutdown ? AbortSignal.any([shutdown, timeout]) : timeout;
    const lastRun = await tenantStorage.run(owner, async (): Promise<AutomationResult> => {
      const guard = async () => {
        signal.throwIfAborted();
        if (
          !(await collection().findOne({ ...filter, enabled: true }, { projection: { _id: 1 } }))
        ) {
          throw new AutomationError('AUTOMATION_STOPPED', 409);
        }
        await deps.resolveOwner(owner);
      };
      try {
        const user = await deps.resolveOwner(owner);
        const conversationId = await deps.execute(claim, { user, id, signal, guard });
        return { status: 'succeeded', at: new Date().toISOString(), conversationId };
      } catch (error) {
        const code = timeout.aborted ? 'AUTOMATION_TIMEOUT' : codeOf(error);
        logger.warn('[Automation] Scheduled task failed', { taskId: next.id, runId: id, code });
        return { status: 'failed', at: new Date().toISOString(), code };
      }
    });
    await collection().updateOne(filter, { $set: { lastRun }, $unset: { lease: '' } });
  };

  return {
    router,
    tick,
    start: () => {
      const controller = new AbortController();
      let running = 0;
      const run = async () => {
        if (running >= MAX_ACTIVE_RUNS || controller.signal.aborted) return;
        running += 1;
        try {
          await tick(new Date(), controller.signal);
        } catch (error) {
          logger.error('[Automation] Scheduled task scan failed', { code: codeOf(error) });
        } finally {
          running -= 1;
        }
      };
      const timer = setInterval(() => void run(), 10_000);
      timer.unref();
      void run();
      return () => {
        clearInterval(timer);
        controller.abort();
      };
    },
  };
}
