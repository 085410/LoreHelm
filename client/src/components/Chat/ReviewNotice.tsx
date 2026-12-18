import { useEffect, useState } from 'react';
import { AlertTriangle, HeartHandshake } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@lorehelm/client';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';

export default function ReviewNotice({
  children,
  autoOpen = false,
}: {
  children?: ReactNode;
  autoOpen?: boolean;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(autoOpen);
  useEffect(() => {
    if (autoOpen) setOpen(true);
  }, [autoOpen]);
  const title = localize('com_ui_assistant_review_title', {
    defaultValue: '助手暂时休息一下，需管理员更新哦',
    fallbackLng: [],
  });
  const description = localize('com_ui_assistant_review_description', {
    defaultValue:
      '当前助手关联的工具接口或领域方案发布配置发生了变化，暂时无法继续对话。请先联系管理员处理差异；处理完成后，LoreHelm 就可以继续帮你啦～',
    fallbackLng: [],
  });
  const steps = localize('com_ui_assistant_review_steps', {
    defaultValue:
      '管理员请在「智能体编排 → 业务配置」移除已废弃的工具，从最新 MCP 目录重新选择并核对接口，然后重新发布所有受影响的领域方案。',
    fallbackLng: [],
  });
  return (
    <>
      <section
        role="alert"
        className="mb-5 rounded-2xl border border-amber-300/70 bg-amber-50/70 p-4 text-sm dark:border-amber-700/70 dark:bg-amber-900/10 sm:p-5"
      >
        <p className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          {title}
        </p>
        <p className="mt-2 leading-6 text-text-secondary">{description}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3 border-amber-300/70 text-amber-800 dark:text-amber-200"
          onClick={() => setOpen(true)}
        >
          {localize('com_ui_assistant_review_details', {
            defaultValue: '查看差异与处理方式',
            fallbackLng: [],
          })}
        </Button>
        {children && <div className="mt-3">{children}</div>}
      </section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] max-w-xl overflow-y-auto rounded-2xl border border-border-light p-6 shadow-xl">
          <DialogHeader>
            <HeartHandshake aria-hidden="true" className="mb-2 size-8 text-amber-600" />
            <DialogTitle className="pr-6 text-lg">{title}</DialogTitle>
            <DialogDescription className="pt-2 leading-6">{description}</DialogDescription>
          </DialogHeader>
          <p className="rounded-xl bg-amber-500/5 p-4 text-sm leading-6 text-text-secondary">
            {steps}
          </p>
          <div className="flex justify-end">
            <Button type="button" variant="submit" onClick={() => setOpen(false)}>
              {localize('com_ui_assistant_review_acknowledge', {
                defaultValue: '知道啦，联系管理员',
                fallbackLng: [],
              })}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
