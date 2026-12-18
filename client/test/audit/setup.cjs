const i18next = require('i18next');
const { initReactI18next } = require('react-i18next');
i18next
  .use(initReactI18next)
  .init({ lng: 'en', initImmediate: false, resources: { en: { translation: {} } } });
jest.mock('../../src/components/Chat/Messages/Content/confirmation.css', () => ({}));
