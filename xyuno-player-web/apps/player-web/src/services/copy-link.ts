import { app, notify, toastHost } from '../../../../packages/web-shared/src/store';
import { playerPlatform } from '../../../../packages/web-shared/src/services/player-platform';

let latest = 0;

// Use the browser clipboard with the original click's user activation. No
// clipboard read permission, native clipboard bridge or system share fallback.
export async function copyLinkText(value: string, webFallback: '复制链接' | '请手动复制' | 'history'): Promise<boolean> {
  const attempt = ++latest;
  if (!toastHost.value && app.toast === '链接已复制') notify('');
  try {
    await navigator.clipboard.writeText(value);
    return attempt === latest;
  } catch {
    if (attempt !== latest) return false;
    if (!playerPlatform) {
      if (webFallback === 'history') notify('浏览器未允许复制，可选中文字复制哦～');
      else window.prompt(webFallback, value);
      return false;
    }
    const panel = document.createElement('dialog');
    const title = document.createElement('p');
    title.textContent = '未能自动复制，请长按下方文字手动复制。';
    const field = document.createElement('textarea');
    field.readOnly = true;
    field.value = value;
    field.rows = 4;
    field.setAttribute('aria-label', '手动复制');
    const close = document.createElement('button');
    close.className = 'button';
    close.textContent = '关闭';
    close.onclick = () => panel.close();
    panel.onclose = () => panel.remove();
    panel.append(title, field, close);
    document.body.append(panel);
    panel.showModal();
    field.focus();
    field.select();
    return false;
  }
}
