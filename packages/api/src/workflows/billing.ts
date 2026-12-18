import type { Agent, WorkflowExecutionIdentity } from '@lorehelm/data-provider';
import type { ServerRequest, EndpointTokenConfig } from '~/types';
import type { RecordUsageDeps } from '~/agents/usage';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { WorkflowModelPrompt } from './model';
import { getTenantId } from '@lorehelm/data-schemas';
import { getBalanceConfig, getTransactionsConfig } from '~/app/config';
import { checkBalance } from '~/middleware/checkBalance';
import { recordCollectedUsage } from '~/agents/usage';
import { countTokens } from '~/utils/tokenizer';
import { WorkflowError } from './validation';

export function createWorkflowBilling(deps: { balance: CheckBalanceDeps; usage: RecordUsageDeps }) {
  return {
    async preflightModel(
      req: ServerRequest,
      agent: Agent,
      prompt: WorkflowModelPrompt,
      endpointTokenConfig?: EndpointTokenConfig,
    ): Promise<void> {
      if (!req.user?.id || !req.user.tenantId || getTenantId() !== req.user.tenantId)
        throw new WorkflowError('WORKFLOW_BILLING_IDENTITY_MISMATCH', 403);
      const balance = getBalanceConfig(req.config);
      if (!balance?.enabled) return;
      if (!req.user?.id || !req.res)
        throw new WorkflowError('WORKFLOW_BILLING_CONTEXT_REQUIRED', 403);
      const amount = await countTokens(`${prompt.systemPrompt}\n${prompt.userPrompt}`);
      try {
        await checkBalance(
          {
            req,
            res: req.res,
            txData: {
              user: req.user.id,
              model: agent.model ?? undefined,
              endpoint: agent.provider,
              tokenType: 'prompt',
              amount,
              endpointTokenConfig,
            },
          },
          { ...deps.balance, balanceConfig: balance },
        );
      } catch {
        throw new WorkflowError('WORKFLOW_MODEL_BALANCE_DENIED', 403);
      }
    },
    async recordUsage(
      req: ServerRequest,
      usage: UsageMetadata,
      identity: WorkflowExecutionIdentity,
      endpointTokenConfig?: EndpointTokenConfig,
      usageContext = 'workflow',
    ): Promise<void> {
      if (
        req.user?.id !== identity.userId ||
        req.user.tenantId !== identity.tenantId ||
        getTenantId() !== identity.tenantId
      )
        throw new WorkflowError('WORKFLOW_BILLING_IDENTITY_MISMATCH', 403);
      await recordCollectedUsage(deps.usage, {
        user: identity.userId,
        conversationId: identity.conversationId,
        messageId: identity.messageId,
        collectedUsage: [usage],
        model: usage.model,
        context: usageContext,
        balance: getBalanceConfig(req.config),
        transactions: getTransactionsConfig(req.config),
        endpointTokenConfig,
      });
    },
  };
}
