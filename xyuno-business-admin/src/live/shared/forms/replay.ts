// These writes store their result in the product-admin or invitation replay table.
export function supportsReplay(method: string, path: string) {
  const resource = path.replace(/^product\//, "");
  if (resource === path) return false;
  switch (method) {
    case "POST":
      if (resource === "taxonomy") return true;
      if (/^announcements(?:\/[^/]+\/(?:publish|offline))?$/.test(resource)) return true;
      return /^(catalog|activities|cdk|prices|purpose-prices|benefits|payment-offers|badges|notices|creator-revenue|prompt-bindings|guardrail-label-prompts|invite-policy(?:\/records)?|registration-invites|dashboard\/push-weights|accounts\/(?:create|batch-suspend))$/.test(resource)
        || /^(reviews|creators|withdrawals|participations)\/[^/]+\/decision$/.test(resource)
        || /^(publications\/[^/]+\/takedown|cdk\/[^/]+\/revoke|reports\/[^/]+\/resolve|earnings\/[^/]+\/settle)$/.test(resource);
    case "PATCH":
      if (/^taxonomy\/[^/]+$/.test(resource)) return true;
      if (/^announcements\/[^/]+$/.test(resource)) return true;
      return /^(accounts|activities|catalog)\/[^/]+$/.test(resource)
        || /^registration-invites\/[1-9]\d{0,17}$/.test(resource);
    case "DELETE":
      if (/^announcements\/[^/]+$/.test(resource)) return true;
      return /^registration-invites\/[1-9]\d{0,17}$/.test(resource) || /^accounts\/[^/]+$/.test(resource);
    default:
      return false;
  }
}
