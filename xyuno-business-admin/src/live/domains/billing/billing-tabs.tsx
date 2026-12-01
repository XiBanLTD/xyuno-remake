import { Link } from "@tanstack/react-router";

export function BillingTabs({ wallet }: { wallet: boolean }) {
  return (
    <nav aria-label="账单视图" className="flex gap-2 border-b">
      {(["requests", "wallet"] as const).map((key) => (
        <Link
          key={key}
          to="/$module"
          params={{ module: "billing" }}
          search={key === "wallet" ? { view: "wallet" } : {}}
          aria-current={wallet === (key === "wallet") ? "page" : undefined}
          className={
            "-mb-px border-b-2 px-4 py-2.5 text-sm " +
            (wallet === (key === "wallet")
              ? "border-primary font-semibold text-primary"
              : "border-transparent text-muted-foreground")
          }
        >
          {key === "wallet" ? "账号钱包" : "调用账单"}
        </Link>
      ))}
    </nav>
  );
}
