import { useCallback } from 'react';
import { useSetRecoilState } from 'recoil';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from '@lorehelm/data-provider';
import type { TConversation } from '@lorehelm/data-provider';
import { isSavedConversationId } from '~/utils/convos';
import { fetchMessages } from '~/data-provider/Messages/queries';
import { beginConversationLaunch } from '~/hooks/SSE/conversationLaunch';
import store from '~/store';

const useNavigateToConvo = (index = 0) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setSubmission = useSetRecoilState(store.submissionByIndex(index));
  const setIsSubmitting = useSetRecoilState(store.isSubmittingFamily(index));
  const setShowStopButton = useSetRecoilState(store.showStopButtonByIndex(index));

  const navigateToConvo = useCallback(
    (conversation?: TConversation | null) => {
      const id = conversation?.conversationId;
      if (!isSavedConversationId(id)) return;

      beginConversationLaunch(index);
      setIsSubmitting(false);
      setShowStopButton(false);
      setSubmission(null);

      const path = `/c/${encodeURIComponent(id)}`;
      navigate(path, { state: { focusChat: true } });
      void queryClient.prefetchQuery([QueryKeys.messages, id], () =>
        fetchMessages(queryClient, id, path),
      );
    },
    [index, navigate, queryClient, setIsSubmitting, setShowStopButton, setSubmission],
  );

  return { navigateToConvo };
};

export default useNavigateToConvo;
