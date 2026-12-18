import { atomFamily } from 'recoil';
import { readOntologySources } from '~/utils/ontology';

export const ontologySourcesByScope = atomFamily<
  string[],
  { scope: string; conversationId: string }
>({
  key: 'ontologySourcesByScope',
  default: ({ scope, conversationId }) => readOntologySources(scope || undefined, conversationId),
});
