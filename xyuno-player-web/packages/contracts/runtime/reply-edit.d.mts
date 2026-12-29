export interface ReplyTextPart { text: string; start: number; end: number; }
export function replyTextParts(source: string): ReplyTextPart[];
export function editReplyText(source: string, values: string[]): string;
