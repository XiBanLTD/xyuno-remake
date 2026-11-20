export interface PureChatOptions {
  enabled: boolean;
  supplementalDescription: boolean;
  beforeStatus: boolean;
  afterStatus: boolean;
}
export const DEFAULT_PURE_CHAT: Readonly<PureChatOptions>;
export function normalizePureChat(value?: unknown, fallback?: Partial<PureChatOptions>): PureChatOptions;
export function effectivePureChat(content?: any, conversationOptions?: unknown): PureChatOptions;
export function pureChatPrompt(options?: unknown): string;
export function normalizePureChatReply(source?: unknown, options?: unknown): string;
