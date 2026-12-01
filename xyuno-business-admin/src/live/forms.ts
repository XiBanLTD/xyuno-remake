import { type Row } from "./api";
import { createFormSpec, type FormSpec } from "./operations/form-model";
import { customerForm } from "./operations/customers/forms";
import { contentForm } from "./operations/content/forms";
import { commerceForm } from "./operations/commerce/forms";
import { inviteForm } from "./operations/invitations/forms";
import { dashboardForm } from "./operations/content/dashboard-form";
import { priceForm } from "./operations/pricing/form";
export { localDate, type Field, type FormSpec } from "./operations/form-model";
export { supportsReplay } from "./operations/form-replay";
export { priceForm, type PriceModelOption } from "./operations/pricing/form";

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
    case "dashboard": return dashboardForm(module, action, row, ids);
    default: return createFormSpec(module, action, row);
  }
}
export { visibleFields } from "./operations/form-fields";
