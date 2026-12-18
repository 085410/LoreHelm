const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { FormProvider, useForm } = require('react-hook-form');
const { render, cleanup, screen, fireEvent } = require('@testing-library/react');

jestApi.mock('@lorehelm/client', () => ({
  Skeleton: (props) => <span {...props} data-testid="avatar-loading" />,
  SquirclePlusIcon: () => <svg data-testid="empty-icon" />,
  useToastContext: () => ({ showToast: jestApi.fn() }),
}));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('~/utils', () => ({ cn: (...classes) => classes.filter(Boolean).join(' ') }));
jestApi.mock('~/data-provider', () => ({
  useGetFileConfig: () => ({ data: {} }),
  useUploadAvatarMutation: () => ({ isLoading: false, mutateAsync: jestApi.fn() }),
}));

const Avatar = require('../../src/components/SidePanel/Agents/AgentAvatar').default;
const IconField = require('../../src/components/MCP/MCPServiceIconField').default;
const {
  DEFAULT_ENTERPRISE_AGENT_AVATAR,
  RATE_OFFICIAL_RESOURCE_ICON,
} = require('../../src/constants/rateAssets');

afterEach(cleanup);

function EnterpriseForm({ avatar = null }) {
  const methods = useForm({
    defaultValues: { avatar_preview: '', avatar_action: null, avatar_file: null },
  });
  return (
    <FormProvider {...methods}>
      <Avatar compact avatar={avatar} />
      <output data-testid="dirty">{String(methods.formState.isDirty)}</output>
      <output data-testid="values">{JSON.stringify(methods.watch())}</output>
    </FormProvider>
  );
}

test('creating an enterprise assistant immediately previews the robot without changing form values', () => {
  const { container } = render(<EnterpriseForm />);
  const preview = screen
    .getByRole('button', { name: 'com_ui_upload_agent_avatar_label' })
    .querySelector('img');
  expect(preview.getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
  fireEvent.load(preview);
  expect(screen.getByTestId('dirty').textContent).toBe('false');
  expect(JSON.parse(screen.getByTestId('values').textContent)).toEqual({
    avatar_preview: '',
    avatar_action: null,
    avatar_file: null,
  });
  expect(container.querySelector('input[type="file"]').files).toHaveLength(0);
});

test('removing a saved custom avatar previews the robot while retaining the explicit reset action', () => {
  render(<EnterpriseForm avatar={{ filepath: '/custom.png' }} />);
  const button = screen.getByRole('button', { name: 'com_ui_upload_agent_avatar_label' });
  expect(button.querySelector('img').getAttribute('src')).toBe('/custom.png');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_reset_var' }));
  expect(button.querySelector('img').getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
  expect(JSON.parse(screen.getByTestId('values').textContent)).toMatchObject({
    avatar_action: 'reset',
    avatar_preview: '',
    avatar_file: null,
  });
});

test('a failed custom editor image falls back to the robot and finishes loading', () => {
  render(<EnterpriseForm avatar={{ filepath: '/broken.png' }} />);
  const button = screen.getByRole('button', { name: 'com_ui_upload_agent_avatar_label' });
  fireEvent.error(button.querySelector('img'));
  expect(button.querySelector('img').getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
  fireEvent.load(button.querySelector('img'));
  expect(screen.queryByTestId('avatar-loading')).toBeNull();
});

function OfficialIcon({ onChange }) {
  const [value, setValue] = React.useState('');
  return (
    <IconField
      value={value}
      defaultIcon={RATE_OFFICIAL_RESOURCE_ICON}
      layout="stacked"
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

test('official MCP previews its logo without persisting a synthetic upload or showing a remove action', () => {
  const onChange = jestApi.fn();
  const { container } = render(<OfficialIcon onChange={onChange} />);
  expect(container.querySelector('img').getAttribute('src')).toBe(RATE_OFFICIAL_RESOURCE_ICON);
  expect(screen.queryByRole('button', { name: /com_ui_remove_icon/ })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test('removing an official MCP custom icon restores the official logo', () => {
  const onChange = jestApi.fn();
  const view = render(
    <IconField
      value="/custom-service.png"
      defaultIcon={RATE_OFFICIAL_RESOURCE_ICON}
      layout="stacked"
      onChange={onChange}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /com_ui_remove_icon/ }));
  expect(onChange).toHaveBeenCalledWith('');
  view.rerender(
    <IconField
      value=""
      defaultIcon={RATE_OFFICIAL_RESOURCE_ICON}
      layout="stacked"
      onChange={onChange}
    />,
  );
  expect(view.container.querySelector('img').getAttribute('src')).toBe(RATE_OFFICIAL_RESOURCE_ICON);
});

test('a persisted official default icon is displayed without a redundant remove action', () => {
  const { container } = render(
    <IconField
      value={RATE_OFFICIAL_RESOURCE_ICON}
      defaultIcon={RATE_OFFICIAL_RESOURCE_ICON}
      layout="stacked"
      onChange={jestApi.fn()}
    />,
  );
  expect(container.querySelector('img').getAttribute('src')).toBe(RATE_OFFICIAL_RESOURCE_ICON);
  expect(screen.queryByRole('button', { name: /com_ui_remove_icon/ })).toBeNull();
});
