import type { RolePresentation } from '../../../contracts/types';

export function bindImportedStatus(content: {
  presentation?: RolePresentation;
  outputRules?: string;
  variables?: Record<string, unknown>;
}): { presentation: RolePresentation; variables: Record<string, unknown> } | undefined;
