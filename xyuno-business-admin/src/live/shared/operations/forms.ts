import { type Row } from "../../infra/api";
import { createFormSpec, type FormSpec } from "../forms/model";
import { customerForm } from "../../domains/accounts/forms";
import { contentForm } from "../../domains/content/forms";
import { commerceForm } from "../../domains/commerce/forms";
import { inviteForm } from "../../domains/invitations/forms";
import { dashboardForm } from "../../domains/content/dashboard-form";
import { priceForm } from "../../domains/billing/price-form";
import { purposePriceForm } from "../../domains/billing/purpose-price-form";
import { benefitsForm } from "../../domains/commerce/benefits-form";
import { paymentOfferForm } from "../../domains/commerce/payment-offer-form";
export { localDate, type Field, type FormSpec } from "../forms/model";
export { supportsReplay } from "../forms/replay";
export { priceForm, type PriceModelOption } from "../../domains/billing/price-form";

/** Compatibility entry for existing callers; each domain owns its request body and validation. */
export function formSpec(module: string, action: string, row: Row = {}, ids: string[] = []): FormSpec {
  switch (module) {
    case "accounts": return customerForm(module, action, row, ids);
    case "reviews": case "publications": case "creators": case "reports":
      return contentForm(module, action, row);
    case "catalog": case "activities": case "participations": case "earnings": case "withdrawals": case "cdk":
      return commerceForm(module, action, row);
    case "invite-policy": case "registration-invites": return inviteForm(module, action, row);
    case "prices": return priceForm(row);
    case "purpose-prices": return purposePriceForm(row);
    case "benefits": return benefitsForm(row);
    case "payment-offers": return paymentOfferForm(row);
    case "dashboard": return dashboardForm(module, action, row, ids);
    default: return createFormSpec(module, action, row);
  }
}
export { visibleFields } from "../forms/fields";
