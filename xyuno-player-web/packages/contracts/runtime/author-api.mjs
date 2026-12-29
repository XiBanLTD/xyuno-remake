// Serialized into each author document before its first script runs.
export function prepareAuthorRealm(realm, origins = []) {
    function deny() { throw new realm.DOMException('Card API is unavailable', 'NotAllowedError'); }
    const denyMethod = (obj, name) => {
      if (obj && name in obj) Object.defineProperty(obj, name, { value: deny, configurable: false, writable: false });
    };
    if (origins.length) {
      const allowed = new Set(origins);
      const check = input => {
        const url = new URL(input);
        if (url.protocol !== 'https:' || url.username || url.password || !allowed.has(url.origin))
          throw new realm.DOMException('地址不在卡片 HTTPS 白名单内', 'SecurityError');
        return url.href;
      };
      const fetch = realm.fetch.bind(realm);
      Object.defineProperty(realm, 'fetch', { value: async (input, init) => {
        const request = new Request(input, init);
        check(request.url);
        return fetch(request, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      } });
      // In an opaque frame every allowed HTTPS URL is cross-origin.
      const proto = realm.XMLHttpRequest.prototype;
      const open = proto.open;
      Object.defineProperty(proto, 'withCredentials', { get: () => false, set(value) { if (value) deny(); } });
      realm.Object.defineProperty(proto, 'open', { value(method, url, async = true, user, password) {
        if (user != null || password != null) deny();
        return open.call(this, method, check(url), async);
      } });
    } else for (const name of ['fetch', 'XMLHttpRequest']) denyMethod(realm, name);
    for (const name of ['WebSocket', 'EventSource']) denyMethod(realm, name);
    const nav = realm.navigator;
    denyMethod(nav, 'sendBeacon');
    for (const name of ['geolocation', 'credentials', 'serviceWorker']) {
      if (name in nav) Object.defineProperty(nav, name, { get: deny, configurable: false });
    }
    if (nav.mediaDevices && 'getUserMedia' in nav.mediaDevices)
      Object.defineProperty(nav.mediaDevices, 'getUserMedia', { get: deny, configurable: false });
    for (const name of ['read', 'readText']) denyMethod(nav.clipboard, name);
    for (const name of ['write', 'writeText']) {
      const clipboard = nav.clipboard;
      if (!clipboard?.[name]) continue;
      const write = clipboard[name].bind(clipboard);
      Object.defineProperty(clipboard, name, { value: (...args) => {
        if (!nav.userActivation?.isActive) return deny();
        return write(...args);
      } });
    }
}
