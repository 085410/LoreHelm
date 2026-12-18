import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@lorehelm/client';
import { dataService, isWorkflowNodeTestable } from '@lorehelm/data-provider';
import type {
  WorkflowNode,
  WorkflowObject,
  AgentWorkbenchDebugResult,
  TFile,
} from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import FileAttachmentCard from '~/components/Chat/Messages/Content/FileAttachmentCard';
import { useAttachmentLink } from '~/components/Chat/Messages/Content/Parts/LogLink';
import JsonValueEditor from './JsonValueEditor';
import Runs from './Runs';
import { workflowStatusKeys } from './status';
import { workflowErrorCode } from './draft';
function Artifact({ file }: { file: TFile }) {
  const { handleDownload } = useAttachmentLink({
    href: file.filepath,
    filename: file.filename,
    file_id: file.file_id,
    user: file.user,
    source: file.source,
  });
  return <FileAttachmentCard file={file} displayName={file.filename} onDownload={handleDownload} />;
}
export default function NodeTest({
  node,
  assistantId,
  workflowId,
  revision,
  dirty,
  compact = false,
}: {
  node: WorkflowNode;
  assistantId?: string;
  workflowId?: string;
  revision?: number;
  dirty: boolean;
  compact?: boolean;
}) {
  const localize = useLocalize();
  const [inputs, setInputs] = useState<WorkflowObject>(() =>
    Object.fromEntries(
      Object.entries(node.inputs).map(([key, binding]) => [
        key,
        binding.kind === 'literal' ? binding.value : null,
      ]),
    ),
  );
  const [invalid, setInvalid] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>(),
    [result, setResult] = useState<AgentWorkbenchDebugResult>();
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);
  const ready = Boolean(workflowId && revision && !dirty && isWorkflowNodeTestable(node.type));
  const run = async () => {
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    const active = new AbortController();
    controller.current = active;
    try {
      const workbench = assistantId
        ? (await dataService.getAgentWorkbench(assistantId)).workbench
        : undefined;
      setResult(
        workbench && assistantId
          ? await dataService.testWorkflowNode(
              assistantId,
              {
                expectedRevision: workbench.revision,
                workflowId: workflowId!,
                workflowRevision: revision!,
                nodeId: node.id,
                inputs,
              },
              active.signal,
            )
          : await dataService.testStandaloneWorkflowNode(
              workflowId!,
              {
                expectedRevision: revision!,
                nodeId: node.id,
                inputs,
              },
              active.signal,
            ),
      );
    } catch (e) {
      if (active.signal.aborted) return;
      setError(
        workflowErrorCode(e && typeof e === 'object' ? e : null) ?? 'WORKFLOW_NODE_TEST_FAILED',
      );
    } finally {
      setBusy(false);
    }
  };
  if (!isWorkflowNodeTestable(node.type)) return null;
  return (
    <details
      open={compact || undefined}
      className={
        compact
          ? 'space-y-3 text-xs'
          : 'm-4 space-y-3 rounded-lg border border-border-light p-3 text-xs'
      }
    >
      <summary hidden={compact} className="cursor-pointer font-semibold">
        {localize('com_ui_workflow_node_test')}
      </summary>
      <p className="my-3 leading-5 text-text-secondary">
        {localize('com_ui_workflow_node_test_help')}
      </p>
      <JsonValueEditor
        objectOnly
        value={inputs}
        label={localize('com_ui_workflow_node_test_inputs')}
        onValidityChange={setInvalid}
        onChange={(value) => setInputs((value as WorkflowObject) ?? {})}
      />
      {!ready ? (
        <p>
          {localize(
            assistantId
              ? 'com_ui_workflow_node_test_save'
              : 'com_ui_workflow_node_test_save_workflow',
          )}
        </p>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={!ready || busy || invalid}
        onClick={() => void run()}
      >
        {busy ? <Spinner className="size-3" /> : null}
        {localize('com_ui_workflow_node_test')}
      </Button>
      {error ? <p role="alert">{error}</p> : null}
      {result ? (
        <div className="space-y-3">
          <p>
            {localize(workflowStatusKeys[result.status])}
            {result.errorCode ? ` · ${result.errorCode}` : ''}
          </p>
          {result.text ? <p className="whitespace-pre-wrap">{result.text}</p> : null}
          {result.files.map((file) => (
            <Artifact key={file.file_id} file={file} />
          ))}
          <details className="rounded-lg border border-border-light p-3">
            <summary className="cursor-pointer font-semibold">
              {localize('com_ui_workflow_runs')}
            </summary>
            <div className="mt-3">
              <Runs initialRunId={result.runId} nodeTest />
            </div>
          </details>
        </div>
      ) : null}
    </details>
  );
}
