import { useCallback } from 'react';
import { useRecoilState, useRecoilValue, useSetRecoilState } from 'recoil';
import { Constants } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { getChatCapabilityScope } from '~/utils/chatCapabilities';
import { writeOntologySources } from '~/utils/ontology';
import { ontologySourcesByScope } from '~/store/ontology';
import store, { ephemeralAgentByConvoId } from '~/store';

export default function useOntologySources() {
  const { user } = useAuthContext();
  const scope = getChatCapabilityScope(user);
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const conversationId = conversation?.conversationId || Constants.NEW_CONVO;
  const setEphemeral = useSetRecoilState(ephemeralAgentByConvoId(conversationId));
  const [value, setValue] = useRecoilState(
    ontologySourcesByScope({ scope: scope || '', conversationId }),
  );

  const onChange = useCallback(
    (ids: string[]) => {
      writeOntologySources(scope, conversationId, ids);
      setValue(ids);
      setEphemeral((previous) => ({ ...previous, ontologySourceIds: ids }));
    },
    [scope, conversationId, setEphemeral, setValue],
  );

  return { value, onChange };
}
