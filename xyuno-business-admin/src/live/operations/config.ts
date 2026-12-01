import type { Row } from "../api";
import type { OperationDefinition } from "./model";
import { customersLists } from "./customers/config";
import { contentLists } from "./content/config";
import { commerceLists } from "./commerce/config";
import { supportLists } from "./support/config";
import { invitationsLists } from "./invitations/config";
import { pricingLists } from "./pricing/config";

export const operationDefinitions: Record<string, OperationDefinition> = {
  ...customersLists, ...contentLists, ...commerceLists, ...supportLists, ...invitationsLists, ...pricingLists,
};
export const operationActions = (module: string, row: Row) => operationDefinitions[module]?.actions?.(row) ?? [];
