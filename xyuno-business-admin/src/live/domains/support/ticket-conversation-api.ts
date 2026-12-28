import { apiPath } from "../../infra/api";
// v0 and v1 expose the same conversation DTO through independently configured transports.
export const ticketConversationApi = {
  detailPath: (id: string) => `product/tickets/${encodeURIComponent(id)}`,
  // The detail returns the newest messages; this asks for the page that ends before the message `cursor` (PG13).
  olderPath: (id: string, cursor: string) => apiPath(`product/tickets/${encodeURIComponent(id)}`, { message_cursor: cursor }),
  receiptPath: (id: string, key: string, textHash: string) => apiPath(`product/tickets/${encodeURIComponent(id)}/receipt`, { request_id: key, text_sha256: textHash }),
  replyPath: (id: string) => `product/tickets/${encodeURIComponent(id)}/messages`,
};
