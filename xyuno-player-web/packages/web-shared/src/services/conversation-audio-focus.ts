// An opaque author frame can notify the host of playback, but receives only
// a pause command. Register speech in the same group; never share media URLs.
const listeners = new Set<() => void>();
export function conversationAudioFocus(pause: () => void) {
  listeners.add(pause);
  return {
    playing: () => { for (const stop of listeners) if (stop !== pause) stop(); },
    dispose: () => listeners.delete(pause),
  };
}
