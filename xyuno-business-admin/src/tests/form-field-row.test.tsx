// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { FormFieldRow } from "@/live/shared/form-field-row";

test("field label and description/error remain bound to the multiline control", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <FormFieldRow
          label="复核理由"
          htmlFor="reason"
          description="补充依据"
          error="请填写理由"
        >
          {(describedBy) => (
            <textarea
              id="reason"
              aria-describedby={describedBy}
              defaultValue={"第一行\n第二行"}
              disabled
            />
          )}
        </FormFieldRow>,
      ),
    );
    const control = host.querySelector("textarea")!;
    expect(host.querySelector("label")?.htmlFor).toBe(control.id);
    expect(control.value).toBe("第一行\n第二行");
    expect(control.disabled).toBe(true);
    expect(
      control
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent),
    ).toEqual(["补充依据", "请填写理由"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "请填写理由",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
