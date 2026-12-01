import type { Row } from "../../infra/api";
export type OperationAction = { label: string; enabled: boolean };
export type OperationDefinition = {
  columns: string[];
  statuses?: [string, string][];
  actions?: (row: Row) => OperationAction[];
};
