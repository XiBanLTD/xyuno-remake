// v0 and v1 expose the same conversation DTO through independently configured transports.
export const ticketConversationApi = {
  detailPath: (id: string) => `product/tickets/${encodeURIComponent(id)}`,
  receiptPath: (id: string, key: string, textHash: string) => `product/tickets/${encodeURIComponent(id)}/receipt?${new URLSearchParams({ request_id: key, text_sha256: textHash })}`,
  replyPath: (id: string) => `product/tickets/${encodeURIComponent(id)}/messages`,
};
