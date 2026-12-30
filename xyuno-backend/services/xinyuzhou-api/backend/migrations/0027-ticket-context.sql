-- Batch 4 (G4): a ticket message can carry where it was written and a short diagnostic summary. Existing messages have none.
ALTER TABLE product_ticket_messages ADD COLUMN context jsonb;
ALTER TABLE product_ticket_messages ADD CONSTRAINT product_ticket_messages_context_check
  CHECK (context IS NULL OR (jsonb_typeof(context)='object' AND length(context::text)<=4000));
