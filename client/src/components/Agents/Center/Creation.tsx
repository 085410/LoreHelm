import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLocalize } from '~/hooks';
import CreateWorkflow from '~/components/BusinessSkills/Workflows/Create';
import WorkbenchShell from './WorkbenchShell';
import RateWeaveEditor from './RateWeaveEditor';
import Modes from './Modes';

export default function Creation() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const close = () => navigate('/assistants');
  const mode = params.get('orchestration');
  if (mode === 'workflow') return <CreateWorkflow onClose={close} />;
  if (mode === 'rateweave') return <RateWeaveEditor />;
  return (
    <WorkbenchShell
      compact
      title={localize('com_ui_agents_create')}
      status={localize('com_ui_agent_creation_choose')}
      onClose={close}
    >
      <Modes onSelect={(value) => navigate(`/assistants/builder?orchestration=${value}`)} />
    </WorkbenchShell>
  );
}
