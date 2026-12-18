const React = require('react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');

jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('~/components/Agents/Center/WorkbenchShell', () => ({ children, onClose }) => (
  <div role="dialog">
    <button onClick={onClose}>close</button>
    {children}
  </div>
));
jestApi.mock('~/components/Agents/Center/Modes', () => ({ onSelect }) => (
  <div>
    <button onClick={() => onSelect('rateweave')}>Agent Orchestration</button>
    <button onClick={() => onSelect('workflow')}>workflow</button>
  </div>
));
jestApi.mock('~/components/Agents/Center/RateWeaveEditor', () => ({ initial, official }) => (
  <div>
    <output data-testid="initial">{JSON.stringify(initial)}</output>
    <button onClick={official.onClose}>close editor</button>
    <button
      onClick={() =>
        official.onSave({
          name: '官方智能体',
          instructions: '更新提示词',
          provider: 'openAI',
          model: 'preview-model',
          skillBindings: [{ skillId: 'plan-1' }],
          builtinTools: ['report-tool'],
        })
      }
    >
      save Agent Orchestration
    </button>
  </div>
));
jestApi.mock('~/components/BusinessSkills/Workflows/Create', () => ({ onCreate }) => (
  <button
    onClick={() =>
      onCreate({
        name: '官方工作流',
        description: '说明',
        avatar: { kind: 'preset', key: 'workflow' },
      })
    }
  >
    save workflow
  </button>
));
const CatalogDialog = require('../../src/components/Admin/AgentProducts/CatalogDialog').default;
afterEach(cleanup);

test('new official catalogs choose Agent Orchestration or workflow before saving', async () => {
  const onSubmit = jestApi.fn(async () => {});
  const onOpenChange = jestApi.fn();
  render(<CatalogDialog open busy={false} onOpenChange={onOpenChange} onSubmit={onSubmit} />);
  expect(screen.getByRole('button', { name: 'Agent Orchestration' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'workflow' })).toBeTruthy();
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Agent Orchestration'));
  fireEvent.click(screen.getByText('save Agent Orchestration'));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        orchestrationMode: 'rateweave',
        modelRequirement: { provider: 'openAI', model: 'preview-model' },
      }),
    ),
  );
  fireEvent.click(screen.getByText('close editor'));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('existing official Agent Orchestration metadata and dependencies survive editing in the new platform entry', async () => {
  const onSubmit = jestApi.fn(async () => {});
  const catalog = {
    name: '现有智能体',
    instructions: '系统提示词',
    icon: '/images/legacy-upload.png',
    modelRequirement: { provider: 'openAI', model: 'old-model' },
    skillBindings: [{ skillId: 'old-plan' }],
    mcpDependencies: [{ catalogKey: 'official-mcp' }],
    toolExecutionMode: 'SKILL_DERIVED',
  };
  render(
    <CatalogDialog
      open
      busy={false}
      catalog={catalog}
      onOpenChange={jestApi.fn()}
      onSubmit={onSubmit}
    />,
  );
  expect(JSON.parse(screen.getByTestId('initial').textContent)).toMatchObject({
    name: catalog.name,
    instructions: catalog.instructions,
    model: 'old-model',
    avatar: { filepath: catalog.icon },
  });
  fireEvent.click(screen.getByText('save Agent Orchestration'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    icon: catalog.icon,
    mcpDependencies: catalog.mcpDependencies,
    skillBindings: [{ skillId: 'plan-1' }],
    builtinTools: ['report-tool'],
  });
});

test('official workflow creation keeps the workflow mode and preset avatar', async () => {
  const onSubmit = jestApi.fn(async () => {});
  render(<CatalogDialog open busy={false} onOpenChange={jestApi.fn()} onSubmit={onSubmit} />);
  fireEvent.click(screen.getByText('workflow'));
  fireEvent.click(screen.getByText('save workflow'));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '官方工作流',
        orchestrationMode: 'workflow',
        icon: '/assets/agent-presets/workflow.png',
      }),
    ),
  );
});

test('a resumed official draft opens the Agent Orchestration form directly', () => {
  render(
    <CatalogDialog
      open
      resumeRateWeave
      busy={false}
      onOpenChange={jestApi.fn()}
      onSubmit={jestApi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'save Agent Orchestration' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'workflow' })).toBeNull();
});
