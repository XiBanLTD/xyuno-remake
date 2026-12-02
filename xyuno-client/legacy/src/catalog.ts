import type { Story, Workspace } from './types';
export const builtInStories: Story[] = [];
export function emptyWorkspace(): Workspace {
  return {
    version: 2,
    roles: [],
    stories: structuredClone(builtInStories),
    sessions: [],
    masks: [],
    memories: [],
    albums: [],
    collections: [],
    drafts: {},
    profile: {
      name: '旅人',
      bio: '在另一个世界，遇见另一种可能。',
      avatar: '✧',
    },
    preferences: {
      hue: 345,
      saturation: 40,
      mode: 'dark',
      fontSize: 15,
      glass: 37.5,
      replyHints: false,
      quickInput: true,
      reducedMotion: false,
      tilt: false,
      background: '',
    },
  };
}
