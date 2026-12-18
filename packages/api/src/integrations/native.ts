import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { Request } from 'express';
import type { IAgent, IUser, IMessage } from '@lorehelm/data-schemas';
import type { ServerRequest } from '~/types';
import { GenerationJobManager } from '../stream/GenerationJobManager';
import { bindIntegrationExecution } from './context';
import { visibleText, streamText } from './content';
import { IntegrationError } from './errors';

export interface NativeExecution {
  request: Request;
  user: IUser;
  agent: Pick<IAgent, 'id' | 'model'> & Partial<IAgent>;
  prepare?: (req: ServerRequest) => Promise<void>;
  conversationId: string;
  inputMessageId: string;
  responseMessageId: string;
  parentMessageId?: string;
  runId: string;
  message: string;
  timezone: string;
  signal: AbortSignal;
  guard: () => Promise<void>;
  progress: (text: string) => Promise<void>;
}
export interface NativeResponse extends EventEmitter {
  headersSent: boolean;
  statusCode: number;
  status: (code: number) => NativeResponse;
  json: (body: {
    status?: string;
    code?: string;
    current?: number;
    limit?: number;
  }) => NativeResponse;
  setHeader: (name: string, value: string) => NativeResponse;
  end: () => void;
}
/** Cancel only this request's generation, never a newer turn in the same conversation. */
export async function cancelIntegrationGeneration(
  conversationId: string,
  runId: string,
): Promise<void> {
  const job = await GenerationJobManager.getJob(conversationId);
  const stored = await GenerationJobManager.getJobStore().getJob(conversationId);
  if (!job || !stored || stored.requestKey !== runId || stored.createdAt !== job.createdAt) return;
  await GenerationJobManager.runWithJob(job, async () => {
    await GenerationJobManager.abortJob(conversationId);
  });
}
export function createNativeIntegrationExecutor(deps: {
  start: (req: ServerRequest, res: NativeResponse) => Promise<void>;
  message: (userId: string, conversationId: string, messageId: string) => Promise<IMessage | null>;
}): (input: NativeExecution) => Promise<IMessage> {
  return async (input) => {
    await input.guard();
    const req = Object.create(input.request) as ServerRequest;
    Object.assign(req, {
      user: { ...input.user, personalization: { ...input.user.personalization, memories: false } },
      headers: { 'content-type': 'application/json' },
      rawHeaders: [],
      url: '/api/agents/chat',
      originalUrl: '/api/agents/chat',
      cookies: {},
      body: {
        endpoint: 'agents',
        agent_id: input.agent.id,
        text: input.message,
        timezone: input.timezone,
        conversationId: input.conversationId,
        messageId: input.inputMessageId,
        responseMessageId: input.responseMessageId,
        generationRequestId: input.runId,
        parentMessageId: input.parentMessageId || '00000000-0000-0000-0000-000000000000',
        endpointOption: {
          endpoint: 'agents',
          agent: { ...input.agent, version: input.agent.versions?.length ?? 0 },
          agent_id: input.agent.id,
          model_parameters: { model: input.agent.model },
          conversationMode: 'ASSISTANT',
        },
        conversationMode: 'ASSISTANT',
        isTemporary: false,
      },
    });
    bindIntegrationExecution(req, input.guard);
    await input.prepare?.(req);
    input.signal.throwIfAborted();
    const res = new EventEmitter() as NativeResponse;
    let failure: IntegrationError | undefined;
    let started = false;
    let stopRequested = false;
    res.headersSent = false;
    res.statusCode = 200;
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.setHeader = () => res;
    res.end = () => {
      res.headersSent = true;
    };
    res.json = (body) => {
      res.headersSent = true;
      started = body.status === 'started' || body.status === 'existing';
      if (!started)
        failure = new IntegrationError(
          body.code || 'INTEGRATION_START_FAILED',
          res.statusCode,
          '智能体暂时无法启动，请检查接入状态后重试。',
          body.current,
          body.limit,
        );
      if (started && (stopRequested || input.signal.aborted)) stop();
      return res;
    };
    const stop = () => {
      stopRequested = true;
      void cancelIntegrationGeneration(input.conversationId, input.runId).catch(() => {});
    };
    input.signal.addEventListener('abort', stop, { once: true });
    let last = '';
    let completed = false;
    const execution = deps.start(req, res).catch(() => {
      failure = new IntegrationError('INTEGRATION_START_FAILED', 500, '智能体执行未完成。');
    });
    try {
      while (true) {
        input.signal.throwIfAborted();
        if (failure) throw failure;
        await input.guard();
        const job = await GenerationJobManager.getJob(input.conversationId);
        if (job && started) {
          const state = await GenerationJobManager.getResumeState(input.conversationId);
          const text = streamText(visibleText(state?.aggregatedContent));
          if (text !== last) {
            await input.progress(text);
            last = text;
          }
          if (job.status !== 'running') {
            await execution;
            if (job.status !== 'complete')
              throw new IntegrationError(
                'INTEGRATION_GENERATION_FAILED',
                502,
                '智能体执行已中断或失败。',
              );
            const messageId = job.metadata.responseMessageId;
            const message = messageId
              ? await deps.message(input.user.id, input.conversationId, messageId)
              : null;
            if (!message || message.isCreatedByUser || message.error || message.unfinished)
              throw new IntegrationError(
                'INTEGRATION_RESPONSE_INCOMPLETE',
                502,
                '回复未完整保存，请查看该请求状态。',
              );
            completed = true;
            return message;
          }
        }
        await delay(350, undefined, { signal: input.signal });
      }
    } finally {
      input.signal.removeEventListener('abort', stop);
      if (!completed) stop();
      void execution;
    }
  };
}
