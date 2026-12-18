import { Spinner } from '@lorehelm/client';
import useAgentEditor from '~/hooks/Agents/useAgentEditor';
import WorkbenchEditor from '~/components/Agents/Center/WorkbenchEditor';
export default function Debug({
  assistantId,
  onClose,
}: {
  assistantId: string;
  onClose: () => void;
}) {
  const { agentQuery } = useAgentEditor(assistantId);
  if (!agentQuery.data) return <Spinner className="absolute right-4 top-24 size-6" />;
  return (
    <WorkbenchEditor agent={agentQuery.data} onChat={() => {}} debugOnly onDebugClose={onClose} />
  );
}
