import { expect, test } from 'vitest';
import { auditInputServices, auditOutputServices, auditRequestStage } from '../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/security-audit-services.mjs';
test('explicit text service registry retains unknown and image modalities outside text counts', () => {
  for (const code of auditInputServices) expect(auditRequestStage(code)).toBe('input');
  for (const code of auditOutputServices) expect(auditRequestStage(code)).toBe('output');
  for (const code of ['img_query_security_check', 'img_response_security_check', 'new_query_check', 'response_security_check_future', '', 'card_publication_review']) expect(auditRequestStage(code)).toBe('unknown');
  expect(new Set([...auditInputServices, ...auditOutputServices]).size).toBe(15);
});
