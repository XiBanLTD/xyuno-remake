// SVG foreignObject serializes DOM and styles, but not scrollTop. Project
// the visible chat window into the clone only. Never scroll the live page.
export async function feedbackSnapshot(sandbox = false): Promise<File | undefined> {
  try {
    const { default: html2canvas } = await import('html2canvas');
    // The sandbox is a trusted same-origin viewport. Capturing the parent alone
    // leaves its iframe blank in the serialized SVG.
    const frame = sandbox ? document.querySelector<HTMLIFrameElement>('.sandbox-preview-section .conversation-preview > iframe') : null;
    const source = frame?.contentDocument?.getElementById('conversation-preview-root') ?? document.body;
    const viewport = source.ownerDocument.defaultView || window;
    const histories = Array.from(source.querySelectorAll<HTMLElement>('.conversation-history'));
    const offsets = histories.map(history => history.scrollTop);
    const canvas = await html2canvas(source, {
      foreignObjectRendering: true,
      width: viewport.innerWidth,
      height: viewport.innerHeight,
      backgroundColor: null,
      scale: Math.min(window.devicePixelRatio || 1, 2),
      useCORS: true,
      logging: false,
      ignoreElements: element => element.matches(
        '[data-feedback-float], [data-guide], .tour, .feedback-float-backdrop, .toast-message, input[type=password], input[autocomplete=one-time-code]',
      ),
      onclone(doc) {
        doc.querySelectorAll<HTMLElement>('.conversation-history').forEach((history, index) => {
          const entries = history.querySelector<HTMLElement>(':scope > .conversation-entries');
          if (!entries) return;
          history.style.setProperty('overflow', 'clip', 'important');
          history.style.setProperty('scroll-behavior', 'auto', 'important');
          history.scrollTop = 0;
          entries.style.setProperty('translate', '0 ' + -(offsets[index] || 0) + 'px', 'important');
          entries.querySelectorAll<HTMLElement>('[data-message-id]').forEach(node => {
            node.style.setProperty('content-visibility', 'visible', 'important');
          });
        });
        // A remote image cannot be loaded from a serialized SVG. Preserve
        // contrast if a dark background drops out of the feedback image.
        doc.querySelectorAll<HTMLElement>('.conversation-surface.has-scene-background').forEach(surface => {
          const clip = surface.querySelector<HTMLElement>('.conversation-background-clip.full-window');
          if (clip) clip.style.backgroundColor = surface.dataset.tone === 'dark' ? '#25232a' : '#f7f5f3';
        });
      },
    });
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.82));
    if (!blob || blob.size > 5 * 1024 * 1024) return;
    return new File([blob], '页面快照.webp', { type: blob.type });
  } catch {
    return undefined;
  }
}
