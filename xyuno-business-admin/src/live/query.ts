import { useNavigate, useSearch } from "@tanstack/react-router";

export type QueryPatch = Record<string, string | undefined>;

export function useQuery() {
  const search = useSearch({ strict: false }) as Record<string, string>;
  const navigate = useNavigate();
  return [
    search,
    (patch: Record<string, string | undefined>) =>
      void navigate({ to: ".", search: (prev) => ({ ...prev, ...patch }) }),
  ] as const;
}
