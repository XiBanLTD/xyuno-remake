import type { OperationDefinition } from "../../shared/operations/model";

export const pricingLists: Record<string, OperationDefinition> = {
  "prices": {
    columns: [
    "mode",
    "unit_price",
    "input_price",
    "output_price",
    "max_charge",
    "enabled",
  ],
    actions: () => [{ label: "编辑", enabled: true }],
  },
};
