import { FormFieldRow } from "../../shared/form-field-row";
import { SelectControl } from "@xinyuzhou/admin-ui";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { adminRequest, ApiError, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";

const path = "product/dashboard/settings";
const choices = [1, 5, 10, 15, 30, 60, 120, 360, 1440];

export function DashboardSettings({
  lock,
}: {
  lock: (value: boolean) => void;
}) {
  const { token, target } = useAdmin();
  const [settings, setSettings] = useState<Row>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState<{
    interval_minutes: number;
    revision: number;
  }>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    adminRequest(token, path).then(
      (value) => {
        if (active) {
          setSettings(value);
          setError("");
        }
      },
      (e: Error) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, reload]);
  async function save(body: { interval_minutes: number; revision: number }) {
    lock(true);
    setPending(true);
    setError("");
    try {
      const result = await adminRequest(token, path, "PATCH", body);
      setSettings((value) => ({ ...value, ...result }));
      setAttempt(undefined);
      window.dispatchEvent(new Event("dashboard-interval-changed"));
      lock(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === "revision_conflict") {
        setReload((n) => n + 1);
        setAttempt(undefined);
        lock(false);
      } else if (e instanceof ApiError && e.uncertain) {
        setAttempt(body);
      } else {
        setAttempt(undefined);
        lock(false);
      }
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const minutes = Number(settings?.interval_minutes);
  const v1 = target.version === "v1";
  const control = (describedBy?: string) =>
    settings?.can_edit ? (
      <SelectControl
        id={v1 ? "dashboard-update-interval" : undefined}
        aria-describedby={describedBy}
        className="rounded-md border bg-background px-2 py-1"
        value={attempt?.interval_minutes ?? minutes}
        disabled={pending || !!attempt}
        onValueChange={(value) =>
          void save({
            interval_minutes: Number(value),
            revision: Number(settings.revision),
          })
        }
      >
        {[...new Set([...choices, minutes])]
          .sort((a, b) => a - b)
          .map((value) => (
            <option key={value} value={value}>
              {value} 分钟
            </option>
          ))}
      </SelectControl>
    ) : (
      <span>
        {settings ? (
          minutes + " 分钟"
        ) : (
          <DeferredLoading>正在读取…</DeferredLoading>
        )}
      </span>
    );
  return (
    <section className={v1 ? "admin-form space-y-2" : "space-y-2"}>
      <h3 className="text-sm font-semibold text-muted-foreground">数据看板</h3>
      {v1 ? (
        <FormFieldRow
          label="数据更新间隔"
          htmlFor={settings?.can_edit ? "dashboard-update-interval" : undefined}
          error={error}
        >
          {control}
        </FormFieldRow>
      ) : (
        <>
          <label className="flex items-center justify-between gap-3 text-sm">
            数据更新间隔{control()}
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </>
      )}
      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          正在保存…
        </p>
      )}
      {attempt && !pending && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void save(attempt)}
        >
          按原版本重新提交
        </Button>
      )}
      {!settings && error && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setReload((n) => n + 1)}
        >
          重新读取
        </Button>
      )}
    </section>
  );
}
