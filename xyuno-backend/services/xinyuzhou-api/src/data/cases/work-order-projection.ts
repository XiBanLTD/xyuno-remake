// Approval is the recorded review decision, independent of command execution or report outcomes.
export const approvalTimeColumn = `CASE WHEN o.conclusion='approved' THEN (
    SELECT entry->>'at' FROM jsonb_array_elements(o.history) WITH ORDINALITY AS audit(entry,seq)
    WHERE entry->>'event'='decide' AND entry->>'conclusion'='approved'
    ORDER BY seq DESC LIMIT 1
) END`;
