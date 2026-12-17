import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { useQuery } from "../infra/query";

type Origin = { path: string; search: Record<string, string>; label: string };

// Cross-page links carry where they came from; the shell offers the way back.
export function useBackSearch(label: string): { back?: string } {
  // Read the committed location directly so references also render outside a router (tests, previews).
  if (typeof window === "undefined") return {};
  const { pathname, search } = window.location;
  // The router JSON-encodes values that would otherwise parse as numbers or booleans.
  const decode = (value: string) => { try { const parsed: unknown = JSON.parse(value); return typeof parsed === "string" || typeof parsed === "number" ? String(parsed) : value; } catch { return value; } };
  const params = Object.fromEntries([...new URLSearchParams(search)].map(([key, value]) => [key, decode(value)]));
  delete params.back;
  return { back: JSON.stringify({ path: pathname, search: params, label }) };
}

export function readOrigin(value: string | undefined): Origin | undefined {
  if (!value) return;
  try {
    const origin = JSON.parse(value) as Origin;
    if (typeof origin.path !== "string" || !/^\/[a-z0-9-]*$/.test(origin.path) || typeof origin.label !== "string") return;
    if (!origin.search || typeof origin.search !== "object" || Array.isArray(origin.search)) return;
    return origin;
  } catch { return; }
}

export function BackLink() {
  const [query] = useQuery();
  const origin = readOrigin(query.back);
  if (!origin) return null;
  return <Button variant="outline" size="sm" className="self-start" asChild>
    <Link to={origin.path as "/"} search={origin.search as never}>返回{origin.label}</Link>
  </Button>;
}
