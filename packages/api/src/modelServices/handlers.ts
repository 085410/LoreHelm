import type { Request, Response } from 'express';
import type { Types } from 'mongoose';
import type { ModelServiceProviderId } from '@lorehelm/data-schemas';
import type { ModelServiceApi } from './service';
import { isModelServiceError } from './errors';
import { isModelServiceProviderId } from './identity';

type ModelServiceRequest = Request & { user?: { _id?: Types.ObjectId } };

export type ModelServiceHandlers = {
  list: (req: Request, res: Response) => Promise<Response>;
  revealApiKey: (req: Request, res: Response) => Promise<Response | undefined>;
  create: (req: ModelServiceRequest, res: Response) => Promise<Response | undefined>;
  update: (req: ModelServiceRequest, res: Response) => Promise<Response | undefined>;
  remove: (req: Request, res: Response) => Promise<Response | undefined>;
  addManualModel: (req: Request, res: Response) => Promise<Response | undefined>;
  test: (req: Request, res: Response) => Promise<Response | undefined>;
  discover: (req: Request, res: Response) => Promise<Response | undefined>;
};

function resolveProvider(req: Request, res: Response): ModelServiceProviderId | null {
  const providerId = req.params.providerId;
  if (!isModelServiceProviderId(providerId)) {
    res.status(404).json({ message: '不支持的模型服务商' });
    return null;
  }
  return providerId;
}

function sendError(res: Response, error: unknown): Response {
  if (isModelServiceError(error)) {
    return res.status(error.statusCode).json({ message: error.message, code: error.code });
  }
  const message = error instanceof Error ? error.message : '模型服务操作失败';
  return res.status(400).json({ message });
}

export function createModelServiceHandlers(service: ModelServiceApi): ModelServiceHandlers {
  return {
    list: async (_req: Request, res: Response): Promise<Response> => {
      try {
        return res.json(await service.list());
      } catch (error) {
        return sendError(res, error);
      }
    },
    revealApiKey: async (req: Request, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      try {
        res.set('Cache-Control', 'private, no-store');
        res.set('Pragma', 'no-cache');
        return res.json(await service.revealApiKey(providerId));
      } catch (error) {
        return sendError(res, error);
      }
    },
    create: async (req: ModelServiceRequest, res: Response): Promise<Response | undefined> => {
      const { displayName, baseURL, apiKey, iconURL } = req.body ?? {};
      if (
        typeof displayName !== 'string' ||
        typeof baseURL !== 'string' ||
        typeof apiKey !== 'string' ||
        (iconURL !== undefined && typeof iconURL !== 'string')
      ) {
        return res.status(400).json({ message: '模型服务配置无效' });
      }
      try {
        return res.status(201).json(
          await service.create({
            displayName,
            baseURL,
            apiKey,
            iconURL,
            createdBy: req.user?._id,
          }),
        );
      } catch (error) {
        return sendError(res, error);
      }
    },
    update: async (req: ModelServiceRequest, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      const { enabled, baseURL, apiKey, enabledModels, displayName, modelSettings } =
        req.body ?? {};
      if (
        typeof enabled !== 'boolean' ||
        typeof baseURL !== 'string' ||
        (enabledModels !== undefined && !Array.isArray(enabledModels)) ||
        (displayName !== undefined && typeof displayName !== 'string')
      ) {
        return res.status(400).json({ message: '模型服务配置无效' });
      }
      try {
        return res.json(
          await service.update(providerId, {
            enabled,
            baseURL,
            apiKey: typeof apiKey === 'string' ? apiKey : undefined,
            displayName,
            modelSettings,
            enabledModels: enabledModels?.filter(
              (model: unknown): model is string => typeof model === 'string',
            ),
            updatedBy: req.user?._id,
          }),
        );
      } catch (error) {
        return sendError(res, error);
      }
    },
    remove: async (req: Request, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      try {
        await service.remove(providerId);
        return res.status(204).send();
      } catch (error) {
        return sendError(res, error);
      }
    },
    addManualModel: async (req: Request, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      const { modelId, displayName } = req.body ?? {};
      if (
        typeof modelId !== 'string' ||
        (displayName !== undefined && typeof displayName !== 'string')
      ) {
        return res.status(400).json({ message: '模型配置无效' });
      }
      try {
        return res.json(await service.addManualModel(providerId, { modelId, displayName }));
      } catch (error) {
        return sendError(res, error);
      }
    },
    test: async (req: Request, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      try {
        return res.json(await service.test(providerId));
      } catch (error) {
        return sendError(res, error);
      }
    },
    discover: async (req: Request, res: Response): Promise<Response | undefined> => {
      const providerId = resolveProvider(req, res);
      if (!providerId) return;
      try {
        return res.json(await service.discover(providerId));
      } catch (error) {
        return sendError(res, error);
      }
    },
  };
}
