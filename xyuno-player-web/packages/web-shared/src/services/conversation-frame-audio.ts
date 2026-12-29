// Frontend-only bridge for opaque author frames. No account data crosses it.
function audioBridge(channel: string, initialMuted: boolean, autoplay: boolean, player: boolean, authorPlayback: boolean) {
  const parent = window.parent;
  let muted = initialMuted;
  const apply = () => document.querySelectorAll<HTMLMediaElement>('audio,video').forEach(media => { media.muted = muted; });
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!autoplay && !navigator.userActivation?.hasBeenActive) return Promise.reject(new DOMException('请点击后播放', 'NotAllowedError'));
    this.muted = muted;
    return play.call(this);
  };
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.channel !== channel || event.data.type !== 'conversation-mute' || typeof event.data.muted !== 'boolean') return;
    muted = event.data.muted;
    apply();
  });
  document.addEventListener('volumechange', event => {
    const media = event.target;
    if (muted && media instanceof HTMLMediaElement && !media.muted) media.muted = true;
  }, true);
  new MutationObserver(apply).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    if (player) {
      const audio = document.querySelector<HTMLAudioElement>('audio#cen_global_audio');
      const toggle = document.getElementById('cen_btn_play_g');
      if (audio && toggle) {
        const sync = () => {
          toggle.setAttribute('aria-label', audio.paused ? '播放曲目' : '暂停曲目');
          document.getElementById('cen_pulse_core_g')?.classList.toggle('cen_state_paused', audio.paused);
          document.querySelector('#svg_play_g path')?.setAttribute('d', audio.paused ? 'M8 5v14l11-7z' : 'M6 19h4V5H6v14zm8-14v14h4V5h-4z');
        };
        // The exporter keeps a private boolean that misses an external pause.
        // Derive the control from the actual media, including focus changes.
        toggle.onclick = () => { if (audio.paused) void audio.play().catch(sync); else audio.pause(); };
        for (const type of ['play', 'pause', 'ended', 'error']) audio.addEventListener(type, sync);
        sync();
        for (const el of [toggle, ...document.querySelectorAll<HTMLElement>('.cen_p_track_item')]) {
          el.setAttribute('role', 'button'); el.tabIndex = 0;
          el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
        }
      }
    }
    if (!autoplay || authorPlayback) return;
    const media = document.querySelector<HTMLMediaElement>('audio');
    if (!media || (!media.src && !media.querySelector('source'))) return;
    // One attempt per showcase mount. Never restart a track the user paused.
    let fallback: HTMLButtonElement | undefined;
    const attempt = async () => {
      if (fallback) fallback.disabled = true;
      try { await media.play(); fallback?.remove(); }
      catch (error) {
        if (!fallback) {
          fallback = document.createElement('button');
          fallback.type = 'button'; fallback.className = 'xyuno-audio-resume';
          fallback.style.cssText = 'display:block;min-height:44px;max-width:100%;margin:8px 0;padding:8px 12px;border:1px solid var(--xyuno-line);border-radius:8px;background:var(--xyuno-soft);color:var(--xyuno-ink);font:inherit;cursor:pointer';
          fallback.setAttribute('aria-live', 'polite');
          fallback.addEventListener('click', attempt);
          (media.parentElement || document.body).append(fallback);
        }
        fallback.textContent = error instanceof DOMException && error.name === 'NotAllowedError'
          ? '自动播放被浏览器拦截，点击播放' : '音频加载失败，点击重试';
        fallback.disabled = false;
      }
    };
    media.addEventListener('playing', () => fallback?.remove());
    void attempt();
  }, { once: true });
}
export function frameAudioScript(nonce: string, channel: string, muted: boolean, autoplay = false, player = false, authorPlayback = false) {
  if (!/^[a-z\d]+$/i.test(nonce) || !/^[a-z\d]+$/i.test(channel)) return '';
  return `<script nonce="${nonce}">(${audioBridge.toString()})(${JSON.stringify(channel)},${muted},${autoplay},${player},${authorPlayback});</script>`;
}
