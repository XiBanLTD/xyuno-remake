import { app, businessClient, uid } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';

type Counts = { count: number; own_count: number; liked: boolean };
type Entry = { id: string; liked?: boolean; likeCount?: number; ownLikeCount?: number };
type Action = { cancel: boolean; requestId: string };
type Observer = { entry: Entry; valid: () => boolean };
type Pending = { tail: Promise<void>; confirmed: Counts; actions: Action[]; observers: Observer[] };
// Shared by discovery, home and detail. Navigation must not start a competing
// queue while the old view is still saving the same account/publication.
const pending = new Map<string, Pending>();
const count = (value: unknown) => Math.max(0, Number(value) || 0);
function render(state: Pending) {
  const next = { ...state.confirmed };
  for (const action of state.actions) {
    next.count = Math.max(0, next.count + (action.cancel ? -next.own_count : 1));
    next.own_count = action.cancel ? 0 : next.own_count + 1;
    next.liked = !action.cancel;
  }
  state.observers = state.observers.filter(observer => observer.valid());
  for (const { entry } of state.observers) {
    entry.likeCount = next.count;
    entry.ownLikeCount = next.own_count;
    entry.liked = next.liked;
  }
}

// A newly opened view adopts in-flight taps even without another click there.
export function observePublicationLikes(entry: Entry, valid: () => boolean) {
  const owner = app.key, client = businessClient();
  const state = pending.get(JSON.stringify([owner, entry.id]));
  if (!state) return;
  state.observers.push({ entry, valid: () => owner === app.key && client === businessClient() && valid() });
  render(state);
}

export function publicationLikes() {
  return (entry: Entry, cancel: boolean, valid: () => boolean, error: (message: string) => void) => {
    const owner = app.key, client = businessClient();
    const scope = JSON.stringify([owner, entry.id]);
    const current = () => owner === app.key && client === businessClient();
    const state: Pending = pending.get(scope) || { tail: Promise.resolve(), confirmed: { count: count(entry.likeCount), own_count: count(entry.ownLikeCount), liked: !!entry.liked }, actions: [], observers: [] };
    pending.set(scope, state);
    const action = { cancel, requestId: uid() };
    state.actions.push(action);
    state.observers.push({ entry, valid: () => current() && valid() });
    render(state);
    state.tail = state.tail.then(async () => {
      if (!current()) return;
      try {
        const result = await productRequest('/catalog/works/' + encodeURIComponent(entry.id) + '/like', 'POST', { liked: !cancel }, action.requestId);
        if (current()) state.confirmed = { count: count(result.count), own_count: count(result.own_count), liked: !!result.liked };
      } catch (e) {
        if (current()) {
          if (valid()) error((e as Error).message);
          try {
            const actual = await productRequest('/catalog/works/' + encodeURIComponent(entry.id) + '/interaction');
            if (current()) state.confirmed = { count: count(actual.counts.likes), own_count: count(actual.own_count), liked: !!actual.liked };
          } catch {
            // Retain the last confirmed base. Later taps remain optimistic
            // until their own requests settle; never replay with a new ID.
          }
        }
      }
    }).finally(() => {
      state.actions = state.actions.filter(item => item !== action);
      render(state);
      if (!state.actions.length && pending.get(scope) === state) pending.delete(scope);
    });
    return state.tail;
  };
}
