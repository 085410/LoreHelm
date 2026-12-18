import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { Router } from 'express';
import { getTenantId, createAgentWorkbenchModel } from '@lorehelm/data-schemas';
import {
  agentAvatarUploadSchema,
  agentAvatarPresetPath,
  FileContext,
} from '@lorehelm/data-provider';
import type { IAgent, IMongoFile } from '@lorehelm/data-schemas';
import type {
  Agent,
  AgentWorkbenchConfig,
  AgentAvatarUpload,
  WorkflowIdentity,
} from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types';
import { WorkflowError } from '../workflows/validation';

export async function findPortraitAgent(
  mongoose: typeof import('mongoose'),
  tenantId: string,
  path: string,
): Promise<IAgent | null> {
  const agents = mongoose.model<IAgent>('Agent');
  const current = await agents.findOne({ tenantId, 'avatar.filepath': path }).lean<IAgent>();
  if (current) return current;
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const records = await createAgentWorkbenchModel(mongoose)
    .find({ tenantId, publicationJson: { $regex: escaped } })
    .select('assistantId publicationJson')
    .lean();
  for (const record of records) {
    const release = JSON.parse(record.publicationJson!) as { avatar?: Agent['avatar'] };
    if (release.avatar?.filepath === path)
      return agents.findOne({ tenantId, id: record.assistantId }).lean<IAgent>();
  }
  return null;
}

export async function resolveWorkbenchAvatar(
  mongoose: typeof import('mongoose'),
  identity: WorkflowIdentity,
  value: AgentWorkbenchConfig['avatar'],
  existing?: Agent['avatar'],
  bound = false,
): Promise<Agent['avatar']> {
  if (value.kind === 'existing') return existing ?? null;
  if (value.kind === 'preset')
    return { filepath: agentAvatarPresetPath(value.key), source: 'local' };
  const file = await mongoose
    .model<IMongoFile>('File')
    .findOne({
      tenantId: identity.tenantId,
      ...(bound ? {} : { user: identity.userId }),
      file_id: value.fileId,
      context: FileContext.avatar,
    })
    .lean();
  if (!file || file.filepath !== value.filepath || file.source !== value.source)
    throw new WorkflowError('AGENT_AVATAR_FORBIDDEN', 403);
  return { filepath: value.filepath, source: value.source };
}

export function createAgentPortraitRouter(deps: {
  mongoose: typeof import('mongoose');
  canAuthor: (req: ServerRequest) => Promise<boolean>;
  render: (
    req: ServerRequest,
    id: string,
  ) => Promise<Omit<AgentAvatarUpload, 'kind' | 'fileId'> & { bytes: number; type: string }>;
}): Router {
  const router = Router();
  router.post('/', async (request, res) => {
    const req = request as ServerRequest;
    try {
      if (
        !req.user?.id ||
        !req.user.tenantId ||
        getTenantId() !== req.user.tenantId ||
        !(await deps.canAuthor(req))
      )
        throw new WorkflowError('AGENT_AVATAR_FORBIDDEN', 403);
      if (!req.file) throw new WorkflowError('AGENT_AVATAR_FILE_REQUIRED', 400);
      const id = randomUUID();
      const rendered = await deps.render(req, id);
      const value = agentAvatarUploadSchema.parse({
        kind: 'upload',
        fileId: id,
        filepath: rendered.filepath,
        source: rendered.source,
      });
      await deps.mongoose.model<IMongoFile>('File').create({
        tenantId: req.user.tenantId,
        user: req.user.id,
        file_id: id,
        bytes: rendered.bytes,
        filename: `avatar-${id}`,
        filepath: value.filepath,
        source: value.source,
        type: rendered.type,
        context: FileContext.avatar,
        object: 'file',
        usage: 0,
      });
      res.status(201).json(value);
    } catch (error) {
      res.status(error instanceof WorkflowError ? error.status : 400).json({
        error: error instanceof WorkflowError ? error.code : 'AGENT_AVATAR_UPLOAD_FAILED',
      });
    } finally {
      if (req.file?.path) await unlink(req.file.path).catch(() => undefined);
    }
  });
  return router;
}
