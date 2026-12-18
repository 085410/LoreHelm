/* global jest */
const React = require('react');
const { render, cleanup, screen, fireEvent } = require('@testing-library/react');
const { afterEach, test, expect } = require('@jest/globals');
const { FormProvider, useForm } = require('react-hook-form');

require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('~/data-provider', () => ({
  useBusinessSkillsQuery: () => ({
    isSuccess: true,
    data: {
      skills: Array.from({ length: 5 }, (_, index) => ({
        _id: `skill-${index}`,
        name: `Skill ${index}`,
        description: 'method',
      })),
    },
  }),
  useBusinessSkillBindingSummariesQuery: () => ({ data: { skills: [] } }),
}));
window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
const Picker = require('../../src/components/BusinessSkills/CapabilityPickerDialog').default;
const Bindings = require('../../src/components/SidePanel/Agents/BusinessSkillBindings').default;
const capabilities = ['hn', 'hb'].map((key) => ({
  key,
  name: key,
  description: 'Business',
  kind: 'TOOL_BUNDLE',
}));

afterEach(cleanup);

test('a populated public capability hides the add entry', () => {
  render(
    <Picker capabilities={capabilities} selectedKeys={new Set(['hn'])} onConfirm={jest.fn()} />,
  );
  expect(
    screen.queryByRole('button', { name: 'com_ui_business_skills_add_capability' }),
  ).toBeNull();
});

test('the public capability picker confirms only one choice', () => {
  const onConfirm = jest.fn();
  render(<Picker capabilities={capabilities} selectedKeys={new Set()} onConfirm={onConfirm} />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_business_skills_add_capability' }));
  fireEvent.click(screen.getByRole('button', { name: /hn Business/ }));
  fireEvent.click(screen.getByRole('button', { name: /hb Business/ }));
  fireEvent.click(
    screen.getByRole('button', { name: 'com_ui_business_skills_confirm_capability_selection' }),
  );
  expect(onConfirm).toHaveBeenCalledWith([capabilities[1]]);
});

function Assistant({ count }) {
  const methods = useForm({
    defaultValues: {
      skillBindings: Array.from({ length: count }, (_, index) => ({ skillId: `skill-${index}` })),
    },
  });
  return (
    <FormProvider {...methods}>
      <Bindings />
    </FormProvider>
  );
}

test('three assistant Skills hide other binding choices and unbinding restores them', () => {
  render(<Assistant count={3} />);
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  expect(screen.queryByText('Skill 3')).toBeNull();
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  expect(screen.getAllByRole('checkbox')).toHaveLength(5);
  expect(screen.getAllByRole('checkbox').filter((checkbox) => checkbox.checked)).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('checkbox')[3]);
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});

test('a legacy assistant above the limit can remove bindings until compliant', () => {
  render(<Assistant count={5} />);
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});
