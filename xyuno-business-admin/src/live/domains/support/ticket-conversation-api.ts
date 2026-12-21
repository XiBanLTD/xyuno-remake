import { apiPath } from "../../infra/api";
// v0 and v1 expose the same conversation DTO through independently configured transports.
export const ticketConversationApi = {
  detailPath: (id: string) => `product/tickets/${encodeURIComponent(id)}`,
  receiptPath: (id: string, key: string, textHash: string) => apiPath(`product/tickets/${encodeURIComponent(id)}/receipt`, { request_id: key, text_sha256: textHash }),
  replyPath: (id: string) => `product/tickets/${encodeURIComponent(id)}/messages`,
};
