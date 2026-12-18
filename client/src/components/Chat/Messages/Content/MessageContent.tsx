import { memo, Suspense, useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useTranslation } from 'react-i18next';
import { DelayedRender } from '@lorehelm/client';
import { readClientDeliveryError, sanitizeClientErrorMessage } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import DeliveryError from './DeliveryError';
import ResultWindow from './ResultWindow';
import ResultTables from './ResultTables';
import type { TMessageContentProps, TDisplayProps } from '~/common';
import { messageFailure } from '~/utils/failedTurn';
import { useMessageContext } from '~/Providers';
import useMessageRenderKey from '~/hooks/Messages/useMessageRenderKey';
import MarkdownLite from './MarkdownLite';
import EditMessage from './EditMessage';
import { useLocalize } from '~/hooks';
import Container from './Container';
import Markdown from './Markdown';
import { cn } from '~/utils';
import store from '~/store';

const UNFINISHED_DELAY = 250;
const modelRequestFailureCodes = new Set([
  'MODEL_AUTHORIZATION_FAILED',
  'MODEL_QUOTA_EXHAUSTED',
  'MODEL_RATE_LIMITED',
  'MODEL_CONNECTION_FAILED',
  'MODEL_NOT_FOUND',
  'MODEL_ENDPOINT_NOT_FOUND',
  'MODEL_TOOLS_UNSUPPORTED',
  'MODEL_PROTOCOL_UNSUPPORTED',
  'MODEL_TOOL_PROTOCOL_REJECTED',
  'MODEL_REASONING_PROTOCOL_REJECTED',
  'MODEL_REQUEST_REJECTED',
]);

const parseThinkingContent = (text: string) => {
  return {
    regularContent: text.includes(':::thinking')
      ? text.replace(/:::thinking[\s\S]*?(:::|$)/g, '').trim()
      : text,
  };
};

export const ErrorMessage = ({
  message,
  text = '',
  className = '',
  onRetry,
}: Partial<Pick<TDisplayProps, 'text' | 'className'>> & {
  message?: TMessage;
  onRetry?: () => void;
}) => {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const options = (defaultValue: string) =>
    /^zh(?:-|$)/i.test(i18n.language) ? { defaultValue, fallbackLng: [] } : {};
  const failure = readClientDeliveryError(message?.metadata?.resultDeliveryError);
  const partial = failure?.status === 'PARTIAL';
  const capacity = failure?.reason === 'CONTEXT_LIMIT' || failure?.reason === 'OUTPUT_LIMIT';
  const chart = failure?.reason === 'CHART_VALIDATION';
  const missingStatistics = failure?.diagnostics?.code === 'UPSTREAM_STATISTICS_MISSING';
  const context = failure?.context;
  const modelFailureCode = failure?.diagnostics?.code ?? '';
  let titleText = localize(
    partial ? 'com_ui_delivery_soft_partial_title' : 'com_ui_delivery_soft_failed_title',
    options(partial ? '部分内容已经生成成功' : '这次内容还没准备好'),
  );
  let descriptionText = localize(
    partial
      ? 'com_ui_delivery_soft_partial_description'
      : 'com_ui_delivery_soft_failed_description',
    options(
      partial
        ? '不过在最后整理结果时遇到一点儿小状况。已完成的内容会继续保留，您可以重试下本次请求。'
        : '这次请求遇到一点儿小状况，您可以稍后重试。',
    ),
  );
  let helpText = localize('com_ui_delivery_error_help');
  if (modelFailureCode === 'MODEL_NOT_ACTIVATED') {
    titleText = localize('com_ui_model_not_activated_title', options('所选模型尚未开通'));
    descriptionText = localize(
      'com_ui_model_not_activated_description',
      options(
        '请到火山方舟控制台的「开通管理」开通所选模型后重试，或在聊天顶部切换到已开通的模型，再发送一次。',
      ),
    );
  } else if (
    failure?.diagnostics?.stage === 'MAIN_INITIALIZATION' ||
    message?.metadata?.streamStartFailed === true
  ) {
    titleText = localize('com_ui_initialization_failed_title', options('本次对话未能启动'));
    descriptionText = sanitizeClientErrorMessage(failure?.message ?? text);
    helpText = localize(
      'com_ui_initialization_failed_help',
      options('可以检查模型服务配置、切换可用模型后重新发送，无需刷新页面。'),
    );
  } else if (missingStatistics) {
    titleText = localize('com_ui_delivery_statistics_title', options('还差一份上游统计结果哦～'));
    descriptionText = localize(
      'com_ui_delivery_statistics_description',
      options(
        '上游本轮返回的结果还缺少所需统计。LoreHelm 不会让模型或后端根据原始明细自行计算均值、方差、比值等额外统计，也不会用原始趋势图代替统计图。已有明细和已确认的统计结果会保留，请让上游服务补充对应结果与口径后再继续。抱歉，这部分暂时还不能为您完成哦～',
      ),
    );
    helpText = localize(
      'com_ui_delivery_statistics_help',
      options(
        '展开详情可查看缺少的统计项目。重复提交同一个请求通常无法补齐，请联系数据服务维护者补充对应统计接口或结果。',
      ),
    );
  } else if (capacity) {
    helpText = localize(
      'com_ui_delivery_capacity_help',
      options('可以切换容量更大的模型，或继续指定未完成的部分；长会话也可在新对话中分段分析。'),
    );
  } else if (failure && modelRequestFailureCodes.has(modelFailureCode)) {
    if (!partial) {
      titleText = localize('com_ui_model_request_failed_title', options('模型调用失败'));
    }
    descriptionText = failure.message;
  } else if (chart) {
    if (partial) {
      titleText = localize(
        'com_ui_delivery_soft_chart_title',
        options('有张图暂时没画好，已有结果会保留哦～'),
      );
      descriptionText = localize(
        'com_ui_delivery_soft_chart_description',
        options(
          '不过在最后整理图表时遇到一点儿小状况。已完成的内容会继续保留，您可以重试下本次请求。',
        ),
      );
    }
    helpText = localize(
      'com_ui_delivery_chart_help',
      options('可以减少对比对象或图表数量后再试。这个提示仅表示图表整理失败，不代表上游没有数据。'),
    );
  }
  if (message?.metadata?.deliveryPersistence === 'FAILED')
    helpText = localize('com_ui_delivery_unsaved_description');
  return (
    <Container message={message}>
      <div className={cn('w-full min-w-0 max-w-full', className)}>
        <DeliveryError
          message={sanitizeClientErrorMessage(failure?.message ?? text)}
          errorReference={failure?.errorReference}
          diagnostics={failure?.diagnostics}
          icon={chart && partial ? 'chart' : 'sparkles'}
          partial={partial}
          onRetry={capacity || missingStatistics ? undefined : onRetry}
          details={
            context
              ? localize(
                  context.unit === 'ESTIMATED_TOKENS'
                    ? 'com_ui_delivery_capacity_tokens'
                    : 'com_ui_delivery_capacity_bytes',
                  {
                    ...options(
                      context.unit === 'ESTIMATED_TOKENS'
                        ? '最近一次模型输入约 {{used}} 个 token（估算值）。'
                        : '最近一次模型输入约 {{used}} 字节（未提供 token 计数）。',
                    ),
                    used: context.used.toLocaleString(),
                  },
                )
              : undefined
          }
          labels={{
            title: titleText,
            description: descriptionText,
            help: helpText,
            message: localize('com_ui_delivery_error_message'),
            reference: localize('com_ui_delivery_error_reference'),
            copy: localize('com_ui_delivery_error_copy'),
            copied: localize('com_ui_copied'),
            copyFailed: localize('com_ui_copy_failed'),
            retry: localize('com_ui_retry'),
            expand: localize('com_ui_delivery_details_expand', options('展开详情')),
            collapse: localize('com_ui_delivery_details_collapse', options('收起详情')),
            stage: localize('com_ui_delivery_detail_stage', options('发生阶段')),
            code: localize('com_ui_delivery_detail_code', options('诊断代码')),
            time: localize('com_ui_delivery_detail_time', options('记录时间')),
            chart: localize('com_ui_delivery_detail_chart', options('图表')),
          }}
        />
      </div>
    </Container>
  );
};

const DisplayMessage = ({ text, isCreatedByUser, message, showCursor }: TDisplayProps) => {
  const { isSubmitting = false, isLatestMessage = false } = useMessageContext();
  const enableUserMsgMarkdown = useRecoilValue(store.enableUserMsgMarkdown);

  const showCursorState = useMemo(
    () => showCursor === true && isSubmitting,
    [showCursor, isSubmitting],
  );

  const content = useMemo(() => {
    if (!isCreatedByUser) {
      return <Markdown content={text} isLatestMessage={isLatestMessage} />;
    }
    if (enableUserMsgMarkdown) {
      return <MarkdownLite content={text} />;
    }
    return <>{text}</>;
  }, [isCreatedByUser, enableUserMsgMarkdown, text, isLatestMessage]);

  return (
    <Container message={message}>
      <div
        className={cn(
          'markdown prose message-content dark:prose-invert light w-full break-words',
          isSubmitting && 'submitting',
          showCursorState && text.length > 0 && 'result-streaming',
          isCreatedByUser && !enableUserMsgMarkdown && 'whitespace-pre-wrap',
          isCreatedByUser && 'user-message-bubble',
          isCreatedByUser ? 'dark:text-gray-20' : 'dark:text-gray-100',
        )}
      >
        {content}
      </div>
    </Container>
  );
};

export const UnfinishedMessage = ({ message }: { message: TMessage }) => (
  <ErrorMessage
    message={message}
    text="The response is incomplete; it's either still processing, was cancelled, or censored. Refresh or try a different prompt."
  />
);

const MessageContent = ({
  text,
  edit,
  error,
  unfinished,
  isSubmitting,
  isLast,
  ...props
}: TMessageContentProps) => {
  const { message } = props;
  const { messageId } = message;
  const renderKey = useMessageRenderKey({
    messageId,
    conversationId: message.conversationId,
    siblingIdx: props.siblingIdx,
    isSubmitting,
  });

  const { regularContent } = useMemo(() => parseThinkingContent(text), [text]);
  const showRegularCursor = !message.isCreatedByUser && isLast && isSubmitting;

  const unfinishedMessage = useMemo(
    () =>
      !isSubmitting && unfinished ? (
        <Suspense>
          <DelayedRender delay={UNFINISHED_DELAY}>
            <UnfinishedMessage message={message} />
          </DelayedRender>
        </Suspense>
      ) : null,
    [isSubmitting, unfinished, message],
  );

  const failure = messageFailure(message);
  const partial =
    readClientDeliveryError(message.metadata?.resultDeliveryError)?.status === 'PARTIAL';
  if ((error || failure) && !partial) {
    return <ErrorMessage message={message} text={failure ?? text} />;
  }

  if (edit) {
    return <EditMessage text={regularContent} isSubmitting={isSubmitting} {...props} />;
  }

  return (
    <>
      {!message.isCreatedByUser && <ResultWindow delivery={message.metadata?.resultDelivery} />}
      {(message.isCreatedByUser || regularContent.trim()) && (
        <DisplayMessage
          key={renderKey}
          showCursor={showRegularCursor}
          text={regularContent}
          {...props}
        />
      )}
      {!message.isCreatedByUser && (
        <ResultTables
          value={message.metadata?.resultTables}
          conversationId={message.conversationId}
          messageId={message.messageId}
        />
      )}
      {partial && <ErrorMessage message={message} />}
      {!partial && unfinishedMessage}
    </>
  );
};

const MemoizedMessageContent = memo(MessageContent);
MemoizedMessageContent.displayName = 'MessageContent';

export default MemoizedMessageContent;
