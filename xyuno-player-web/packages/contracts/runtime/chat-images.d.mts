export const CHAT_IMAGE_LIMIT: number;
export function encodeChatImages(text: string, imageIds: string[]): string;
export function splitChatImages(text: string): { text: string; imageIds: string[] };
