import type { TKnowledgeCatalog } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type Materialization = NonNullable<TKnowledgeCatalog['materializations']>[number];

export default function KnowledgeSyncDetails({
  materialization,
}: {
  materialization: Materialization;
}) {
  const localize = useLocalize();
  const options = (defaultValue: string) => ({ defaultValue, fallbackLng: [] });
  const stages = {
    SOURCE: localize('com_ui_kb_sync_stage_source', options('读取源文件')),
    CHUNKING: localize('com_ui_kb_sync_stage_chunking', options('文档分块')),
    EMBEDDING: localize('com_ui_kb_sync_stage_embedding', options('生成向量')),
    INDEXING: localize('com_ui_kb_sync_stage_indexing', options('写入检索索引')),
    COMMITTING: localize('com_ui_kb_sync_stage_committing', options('提交新版本')),
  };
  const stage = materialization.failedStage;
  const stageLabel =
    stage && Object.hasOwn(stages, stage)
      ? stages[stage as keyof typeof stages]
      : localize('com_ui_kb_sync_stage_unknown', options('暂未核验'));
  let help = localize(
    'com_ui_kb_sync_failure_help',
    options('请按错误码检查源文档、向量服务和检索服务，处理后点击同步重试。'),
  );
  if (materialization.errorCode === 'EMBEDDING_AUTH_FAILED')
    help = localize(
      'com_ui_kb_sync_auth_help',
      options('向量服务认证失败，请检查访问凭据后重试。'),
    );
  else if (materialization.errorCode === 'EMBEDDING_QUOTA_EXHAUSTED')
    help = localize('com_ui_kb_sync_quota_help', options('向量服务额度不足，请恢复额度后重试。'));
  else if (
    materialization.errorCode?.includes('SOURCE') ||
    materialization.errorCode?.includes('FILE')
  )
    help = localize(
      'com_ui_kb_sync_source_help',
      options('请确认平台源文档已就绪且原文件仍可读取。'),
    );

  return (
    <details
      className="min-w-0 text-xs text-text-secondary"
      open={materialization.status === 'FAILED'}
    >
      <summary className="cursor-pointer py-1 font-medium">
        {localize('com_ui_kb_sync_details', options('查看同步详情'))}
      </summary>
      <div className="space-y-1.5 break-words py-2">
        <p>
          {localize('com_ui_kb_sync_versions', {
            ...options('租户当前版本 v{{current}}，目标版本 v{{target}}'),
            current: materialization.currentVersion,
            target: materialization.targetVersion,
          })}
        </p>
        {materialization.status === 'FAILED' && (
          <div role="alert" className="space-y-1.5 text-red-700 dark:text-red-400">
            <p>
              {localize('com_ui_kb_sync_failed_stage', {
                ...options('失败阶段：{{stage}}'),
                stage: stageLabel,
              })}
            </p>
            <p>
              {localize('com_ui_kb_sync_error_code', {
                ...options('错误码：{{code}}'),
                code: materialization.errorCode ?? '—',
              })}
            </p>
            <p>{help}</p>
          </div>
        )}
      </div>
    </details>
  );
}
