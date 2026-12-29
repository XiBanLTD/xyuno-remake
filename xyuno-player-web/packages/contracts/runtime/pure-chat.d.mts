export interface PureChatOptions {
  enabled: boolean;
  stageEnabled?: boolean;
  beforeStatus: boolean;
  afterStatus: boolean;
}
export const DEFAULT_PURE_CHAT: Readonly<PureChatOptions>;
export function normalizePureChat(value?: unknown, fallback?: Partial<PureChatOptions>): PureChatOptions;
export const PURE_CHAT_LOCKED_TIP: string;
export function effectivePureChat(content?: any, conversationOptions?: unknown): PureChatOptions | null;
export function dialogueMode(content?: any, conversationOptions?: unknown): PureChatOptions & { stageEnabled: boolean };
export function stagePrompt(options: PureChatOptions): string;
export function replyLengthPrompt(options?: Pick<PureChatOptions, 'enabled'>): string;
export function pureChatPrompt(options?: unknown, innerOs?: boolean): string;
export function normalizePureChatReply(source?: unknown, options?: unknown): string;
