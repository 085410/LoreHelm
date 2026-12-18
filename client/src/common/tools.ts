import type { AuthType } from '@lorehelm/data-provider';

export type ApiKeyFormData = {
  apiKey: string;
  authType?: string | AuthType;
};
