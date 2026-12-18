import { v4, v5 } from 'uuid';
import { getTenantId } from '@lorehelm/data-schemas';

/** Retried starts for one authenticated turn resolve to the same new conversation. */
export function generationConversationId(userId: string, requestKey?: string): string {
  if (!requestKey) return v4();
  return v5(JSON.stringify(['generation', getTenantId(), userId, requestKey]), v5.URL);
}
