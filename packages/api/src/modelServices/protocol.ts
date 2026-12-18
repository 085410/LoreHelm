import type {
  TModelAPIProtocol,
  TModelMetadata,
  TModelServiceModelSettings,
} from '@lorehelm/data-provider';

/** Select a declared wire protocol without inferring model capabilities or rewriting its ID. */
export function modelRequestProtocol(
  metadata: TModelMetadata | undefined,
  settings: Pick<TModelServiceModelSettings, 'requestProtocol'> | undefined,
): TModelAPIProtocol {
  const declared = metadata?.protocols?.supported;
  const explicit = settings?.requestProtocol;
  if (explicit && explicit !== 'auto') return explicit;
  for (const protocol of ['chat-completions', 'responses', 'anthropic', 'gemini'] as const)
    if (declared?.includes(protocol)) return protocol;
  return 'chat-completions';
}

export function assertModelRequestProtocol(
  protocol: TModelAPIProtocol,
  declared: readonly TModelAPIProtocol[] | undefined,
): void {
  if (!declared?.length || declared.includes(protocol)) return;
  throw Object.assign(
    new Error('所选请求协议不在该服务商为当前模型声明的接口清单中，请调整模型协议设置。'),
    { code: 'MODEL_PROTOCOL_UNSUPPORTED', statusCode: 400 },
  );
}
