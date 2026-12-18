import { useState } from 'react';
import { BookOpen, ShieldCheck, ArrowRight } from 'lucide-react';
import {
  Button,
  CloseButton,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
} from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import Artwork from './Artwork';

export default function Guide() {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="rate-guide-trigger"
        onClick={() => setOpen(true)}
        aria-label={localize('com_ui_brand_guide')}
      >
        <BookOpen className="size-4" aria-hidden="true" />
        <span>{localize('com_ui_brand_guide')}</span>
      </Button>
      <OGDialog open={open} onOpenChange={setOpen}>
        <OGDialogContent showCloseButton={false} className="rate-brand-guide max-w-2xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <OGDialogTitle>{localize('com_ui_brand_guide_title')}</OGDialogTitle>
              <OGDialogDescription className="mt-2">
                {localize('com_ui_brand_guide_description')}
              </OGDialogDescription>
            </div>
            <CloseButton aria-label={localize('com_ui_close')} onClick={() => setOpen(false)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {(['rateweave', 'workflow'] as const).map((mode) => (
              <section key={mode} className="rate-brand-story">
                <Artwork mode={mode} />
                <h3>
                  {localize(
                    mode === 'rateweave'
                      ? 'com_ui_agent_mode_rateweave'
                      : 'com_ui_agent_mode_workflow',
                  )}
                </h3>
                <p>
                  {localize(
                    mode === 'rateweave'
                      ? 'com_ui_agent_rateweave_description'
                      : 'com_ui_agent_workflow_description',
                  )}
                </p>
              </section>
            ))}
          </div>
          <p className="rate-brand-assurance">
            <ShieldCheck className="size-4 shrink-0" />
            {localize('com_ui_brand_shared_boundary')}
            <ArrowRight className="ml-auto size-4 shrink-0" />
          </p>
        </OGDialogContent>
      </OGDialog>
    </>
  );
}
