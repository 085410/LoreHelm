import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Button, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import { useGetModelsQuery } from '@lorehelm/data-provider/react-query';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';

type ModelAccessStatus = 'loading' | 'available' | 'missing' | 'error';

interface ModelAccess {
  status: ModelAccessStatus;
  requestConfiguration: () => void;
  retry: () => void;
}

const ModelAccessContext = createContext<ModelAccess | null>(null);

export function ModelAccessProvider({ children }: { children: ReactNode }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const models = useGetModelsQuery({
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  let status: ModelAccessStatus = 'loading';
  if (models.isError) {
    status = 'error';
  } else if (models.isSuccess && !models.data?.initial) {
    const hasModels = Object.values(models.data ?? {}).some(
      (choices) => Array.isArray(choices) && choices.length > 0,
    );
    if (hasModels) status = 'available';
    else if (!models.isFetching) status = 'missing';
  }

  const requestConfiguration = useCallback(() => setConfirmationRequired(true), []);
  const { refetch } = models;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const access = useMemo(
    () => ({ status, requestConfiguration, retry }),
    [status, requestConfiguration, retry],
  );
  const confirm = () => {
    setConfirmationRequired(false);
    navigate('/model-services', { replace: true });
  };

  return (
    <ModelAccessContext.Provider value={access}>
      {children}
      <OGDialog open={confirmationRequired} onOpenChange={() => {}}>
        <OGDialogTemplate
          ref={dialogRef}
          className="max-w-md outline-none focus-visible:outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialogRef.current?.focus({ preventScroll: true });
          }}
          title={localize('com_ui_model_setup_title')}
          showCancelButton={false}
          showCloseButton={false}
          main={
            <p className="text-sm leading-7 text-text-secondary">
              {localize('com_ui_model_setup_message')}
            </p>
          }
          buttons={
            <Button
              type="button"
              variant="submit"
              className="min-w-20 rounded-xl px-5 focus:shadow-none focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[color:color-mix(in_srgb,var(--rate-accent)_70%,var(--border-medium))] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:active:[outline-style:none]"
              onClick={confirm}
            >
              {localize('com_ui_confirm')}
            </Button>
          }
        />
      </OGDialog>
    </ModelAccessContext.Provider>
  );
}

export function ModelAccessGate({
  children,
  allowSavedConversation = false,
}: {
  children: ReactNode;
  allowSavedConversation?: boolean;
}) {
  const { conversationId } = useParams();
  const readingHistory = Boolean(
    allowSavedConversation && conversationId && conversationId !== 'new',
  );
  const access = useContext(ModelAccessContext);
  const localize = useLocalize();
  if (!access) throw new Error('ModelAccessGate requires ModelAccessProvider');
  const { status, requestConfiguration, retry } = access;

  useEffect(() => {
    if (status === 'missing' && !readingHistory) requestConfiguration();
  }, [status, requestConfiguration, readingHistory]);

  if (readingHistory || status === 'available') return <>{children}</>;
  if (status === 'missing') return null;
  if (status === 'error') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
        <p>{localize('com_ui_model_access_error')}</p>
        <Button onClick={retry}>{localize('com_ui_retry')}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-1 items-center justify-center" role="status">
      <Spinner className="size-8" />
    </div>
  );
}
