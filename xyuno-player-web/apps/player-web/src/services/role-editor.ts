import type { RoleCard, Target } from '../../../../packages/contracts/types';

// Every explicit edit entry uses the saved creation mode, including legacy AI
// groups. Drafts are a separate entry point: only the draft page may opt into
// their content, while normal work/detail pages must open the formal work.
export function roleEditorTarget(card: RoleCard, drafts: Record<string, unknown>, preferDraft = false): Target {
  const meta = drafts['roleEditor:' + card.id] as { mode?: string; group?: string } | undefined;
  const group = meta?.group ? drafts['roleEditorGroup:' + meta.group] as { ai?: string; professional?: string } | undefined : undefined;
  const fromAI = meta?.mode === 'ai' || (!meta?.mode && !!(group?.ai && group.professional === card.id));
  const content = preferDraft
    ? (drafts['role:' + card.id] as RoleCard | undefined) || card
    : card;
  const page = meta?.mode === 'professional' ? 'createProBasic'
    : fromAI && !content.identity?.trim() && !content.personality?.trim() ? 'createAI' : 'createSimple';
  return { page, id: card.id, ...(preferDraft ? { draft: true } : {}) };
}
