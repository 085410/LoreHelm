import { sanitizeClientErrorMessage } from '@lorehelm/data-provider';

type ProviderError = Error & {
  status?: number;
  statusCode?: number;
  code?: string;
  param?: string;
  error?: { code?: string; param?: string; message?: string };
};

/** Interpret evidence from this failed request, without inferring or caching model support. */
export function modelRequestFailure(error: Error): { code: string; message: string } | undefined {
  const cause = error as ProviderError;
  const status = cause.status ?? cause.statusCode;
  const code = cause.error?.code ?? cause.code ?? '';
  const detail = `${code} ${cause.error?.message ?? ''} ${cause.message}`;
  const parameter = cause.error?.param ?? cause.param ?? '';
  if (/context_length_exceeded|CONTEXT_WINDOW|NETWORK_POLICY_BLOCKED/.test(code)) return;
  if (/^(?:GENERATION_|AGENT_|MCP_|KNOWLEDGE_|PLATFORM_)/.test(code)) return;
  if (code === 'MODEL_TOOLS_UNSUPPORTED' || code === 'MODEL_PROTOCOL_UNSUPPORTED')
    return { code, message: sanitizeClientErrorMessage(cause.message) };
  if (code === 'ModelNotOpen')
    return {
      code: 'MODEL_NOT_ACTIVATED',
      message:
        '当前火山方舟账号尚未开通所选模型。请到火山方舟控制台的「开通管理」开通该模型后重试，或在 LoreHelm 切换到已开通的模型后重新发送。',
    };
  if (status === 401 || status === 403)
    return {
      code: 'MODEL_AUTHORIZATION_FAILED',
      message:
        '模型服务鉴权失败或当前凭据没有调用权限，请检查该模型服务的密钥与授权，或切换可用模型。',
    };
  if (status === 402 || /credit_balance_exhausted|insufficient balance/i.test(detail))
    return {
      code: 'MODEL_QUOTA_EXHAUSTED',
      message:
        '当前模型服务的余额或付费额度不足，请联系服务所有者检查额度，或切换其他可用模型后重试。',
    };
  if (status === 429)
    return {
      code: 'MODEL_RATE_LIMITED',
      message: '模型服务当前请求过多，暂时无法继续，请稍后重试或切换可用模型。',
    };
  if (
    /timeout|timed out|ETIMEDOUT|ECONN|connection error|fetch failed|network|socket/i.test(detail)
  )
    return {
      code: 'MODEL_CONNECTION_FAILED',
      message: '连接模型服务超时或中断，本次请求未完成，请稍后重试或切换可用模型。',
    };
  if (code === 'model_not_found' || code === 'MODEL_NOT_FOUND')
    return {
      code: 'MODEL_NOT_FOUND',
      message: '模型服务未找到所选模型，请刷新模型列表并选择当前可用的模型。',
    };
  if (status === 404)
    return {
      code: 'MODEL_ENDPOINT_NOT_FOUND',
      message: '模型或请求接口不存在，请检查所选模型和该服务的 API 地址。',
    };
  if (status !== 400 && status !== 422) return;
  const rejection =
    /not support|unsupported|not allowed|unknown|unrecognized|not permitted|不支持|不允许|未知/i.test(
      detail,
    );
  if (
    rejection &&
    /\b(?:tools?|tool_choice|parallel_tool_calls|function_call(?:ing)?)\b/i.test(
      `${parameter} ${detail}`,
    )
  )
    return {
      code: 'MODEL_TOOL_PROTOCOL_REJECTED',
      message:
        '模型服务拒绝了本次标准工具调用协议，这次模型请求没有产生可派发的工具调用。请确认该端点与模型是否支持 function calling，或切换兼容模型。',
    };
  if (
    /\b(?:thinking|reasoning_effort|reasoning_content|reasoning)\b/i.test(`${parameter} ${detail}`)
  )
    return {
      code: 'MODEL_REASONING_PROTOCOL_REJECTED',
      message:
        '模型服务拒绝了本次思考参数或思考内容格式，请检查该端点的参数配置与协议。思考能力标识不代表所有 thinking 参数都通用。',
    };
  return {
    code: 'MODEL_REQUEST_REJECTED',
    message: '模型服务拒绝了本次请求参数，请检查该模型服务的参数与接口配置，或切换可用模型。',
  };
}
