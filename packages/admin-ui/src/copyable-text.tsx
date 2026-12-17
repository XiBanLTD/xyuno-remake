import { useRef, useState, type ReactNode } from 'react';

export type CopyableTextLayoutProps = {
  value: string; label: string;
  renderButton: (props: { disabled: boolean; onClick: () => void; 'aria-label': string }) => ReactNode;
  onCopied: () => void; onCopyError: () => void;
};
export function CopyableTextLayout({ value, label, renderButton, onCopied, onCopyError }: CopyableTextLayoutProps) {
  const [busy, setBusy] = useState(false);
  const copying = useRef(false);
  if (!value.trim()) return <span>—</span>;
  async function copy() {
    if (copying.current) return;
    copying.current = true;
    setBusy(true);
    try { await navigator.clipboard.writeText(value); onCopied(); }
    catch { onCopyError(); }
    finally { copying.current = false; setBusy(false); }
  }
  return <span className="inline-flex max-w-full min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1"><span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>{renderButton({ disabled: busy, onClick: () => void copy(), 'aria-label': `复制${label}` })}</span>;
}
