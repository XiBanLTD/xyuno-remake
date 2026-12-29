export function combineAbortSignals(sources: AbortSignal[]) {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(sources), dispose() {} };
  }

  return fallbackAbortSignals(sources);
}

export function fallbackAbortSignals(sources: AbortSignal[]) {
  // 旧版 WebView 缺少 AbortSignal.any，请求结束后要移除上游监听。
  const controller = new AbortController();
  const dispose = () => {
    for (const source of sources) source.removeEventListener('abort', abort);
  };
  function abort(event: Event) {
    controller.abort((event.target as AbortSignal).reason);
    dispose();
  }
  const aborted = sources.find(source => source.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
  } else {
    for (const source of sources) source.addEventListener('abort', abort, { once: true });
  }

  return { signal: controller.signal, dispose };
}
