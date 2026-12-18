import type { TConversation, TEndpointOption } from '@lorehelm/data-provider';
import type { IUser, AppConfig } from '@lorehelm/data-schemas';
import type { Request } from 'express';

/**
 * LoreHelm-specific request body type that extends Express Request body
 * (have to use type alias because you can't extend indexed access types like Request['body'])
 */
export type RequestBody = {
  ephemeralAgent?: import('@lorehelm/data-provider').TEphemeralAgent;
  messageId?: string;
  fileTokenLimit?: number;
  conversationId?: string;
  parentMessageId?: string;
  endpoint?: string;
  endpointType?: string;
  model?: string;
  key?: string;
  endpointOption?: Partial<TEndpointOption>;
  /** Browser IANA timezone used only to localize allowlisted runtime prompt variables. */
  timezone?: string;
};

export type ServerRequest<TBody = RequestBody, TParams = unknown> = Request<
  TParams,
  unknown,
  TBody
> & {
  user?: IUser;
  config?: AppConfig;
  /** Server-captured conversation creation time used by conversation persistence. */
  conversationCreatedAt?: string;
  /** Conversation loaded while resolving the prompt timestamp anchor, reused by save logic. */
  resolvedConversation?: Partial<TConversation> | null;
  /** Passport strategy that populated req.user for this request. */
  authStrategy?: string;
};
