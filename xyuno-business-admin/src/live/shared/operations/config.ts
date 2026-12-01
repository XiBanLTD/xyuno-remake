import type { Row } from "../../infra/api";
import type { OperationDefinition } from "./model";
import { customersLists } from "../../domains/accounts/config";
import { contentLists } from "../../domains/content/config";
import { commerceLists } from "../../domains/commerce/config";
import { supportLists } from "../../domains/support/config";
import { invitationsLists } from "../../domains/invitations/config";
import { pricingLists } from "../../domains/billing/pricing-config";

export const operationDefinitions: Record<string, OperationDefinition> = {
  ...customersLists, ...contentLists, ...commerceLists, ...supportLists, ...invitationsLists, ...pricingLists,
};
export const operationActions = (module: string, row: Row) => operationDefinitions[module]?.actions?.(row) ?? [];
