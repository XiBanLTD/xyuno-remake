/** Generate an opaque client id in both secure and insecure browser contexts. */
export function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ||
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const n = (Math.random() * 16) | 0;
      return (c === 'x' ? n : (n & 3) | 8).toString(16);
    });
}
