// A minimal router stand-in: one in-memory search object shared by every useQuery call.
// Use with `vi.mock("@tanstack/react-router", () => import("./router-search-store"))`.
import { useSyncExternalStore, type ReactNode } from "react";

export const searchStore = { value: {} as Record<string, string>, listeners: new Set<() => void>() };
export function setSearch(value: Record<string, string>) {
  searchStore.value = value;
  searchStore.listeners.forEach(listener => listener());
}
export const useRouter = () => undefined;
export const useSearch = () => useSyncExternalStore(listener => {
  searchStore.listeners.add(listener);
  return () => { searchStore.listeners.delete(listener); };
}, () => searchStore.value);
export const useNavigate = () => (options: { search: (previous: Record<string, string>) => Record<string, string | undefined> }) =>
  setSearch(Object.fromEntries(Object.entries(options.search(searchStore.value)).filter((entry): entry is [string, string] => entry[1] !== undefined)));
export const Link = ({ children }: { children: ReactNode }) => <a href="#">{children}</a>;
