import { useTranslation } from 'react-i18next';
import type { TOptions } from 'i18next';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const chinese: Partial<Record<TranslationKeys, string>> = {
  com_ui_model_service_key_autosave_hint:
    '修改后点击输入框外任意位置即可保存。清空密钥并保存会停用服务。',
  com_ui_model_service_configuration_title: '模型能力与参数设置',
  com_ui_model_source_catalog: '模型资料目录',
  com_ui_model_source_user: '手动确认',
  com_ui_model_compatibility: '模型能力与接口',
  com_ui_model_compatibility_help:
    '自动识别服务商声明和模型资料。缺少资料时，可按服务商文档手动确认；能力标识不代表已开启或已实测。',
  com_ui_model_capability_auto: '自动识别',
  com_ui_model_capability_supported: '支持',
  com_ui_model_capability_unsupported: '不支持',
  com_ui_model_capability_auto_supported: '资料：支持 · {{source}}',
  com_ui_model_capability_auto_unsupported: '资料：不支持 · {{source}}',
  com_ui_model_capability_auto_unknown: '自动：未确认',
  com_ui_model_capability_manual_help:
    '手动确认仅修改本模型的能力声明，不会开启功能或扩大工具权限。',
  com_ui_model_capability_upstream_limit: '服务商已明确不支持，手动确认不能覆盖此限制。',
  com_ui_model_identity: '实际模型型号',
  com_ui_model_identity_placeholder: '例如 deepseek-v4-flash',
  com_ui_model_identity_help:
    '保存后用于匹配模型资料。火山 ep-* 等接入点可填写对应的实际型号；发送请求时仍使用上方原始模型 ID。',
  com_ui_model_identity_detected: '已识别型号：{{model}} · {{source}}',
  com_ui_model_request_protocol: '模型请求接口',
  com_ui_model_protocol_auto: '自动选择',
  com_ui_model_protocol_chat_completions: 'OpenAI Chat Completions',
  com_ui_model_protocol_responses: 'OpenAI Responses',
  com_ui_model_protocol_anthropic: 'Anthropic Messages',
  com_ui_model_protocol_gemini: 'Google Gemini',
  com_ui_model_protocol_current: '当前采用：{{protocol}}',
  com_ui_model_protocol_declared: '声明支持：{{protocols}} · {{source}}',
  com_ui_model_protocol_unconfirmed: '接口未声明，自动模式使用 OpenAI Chat Completions。',
  com_ui_model_protocol_help:
    '请与服务地址提供的接口保持一致。模型资料中的能力与实际接口兼容性分别判断；选择接口不会改变服务地址或开启能力。',
  com_ui_model_protocol_unavailable: '原生协议暂未接通，可使用 OpenAI 兼容端点。',
  com_ui_model_reasoning_replay: '工具对话的思考内容回传',
  com_ui_model_reasoning_auto: '自动适配',
  com_ui_model_reasoning_enabled: '回传已收到的思考内容',
  com_ui_model_reasoning_disabled: '不回传思考内容',
  com_ui_model_reasoning_help:
    '仅控制工具调用后是否回传模型实际返回的 reasoning_content，不会生成思考内容，也不会开启思考模式。通常保持自动即可。',
};

export default function useModelServiceLocalize() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (key: TranslationKeys, options?: TOptions) =>
    localize(key, {
      ...(/^zh(?:-|$)/i.test(i18n?.language ?? '') && chinese[key]
        ? { defaultValue: chinese[key], fallbackLng: [] }
        : {}),
      ...options,
    });
}
