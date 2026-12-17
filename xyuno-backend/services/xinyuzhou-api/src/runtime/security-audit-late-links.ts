export function auditAccountBindings(value:string):ReadonlyMap<string,string> {
  const bindings:unknown=JSON.parse(value);
  if (!bindings || typeof bindings!=="object" || Array.isArray(bindings))
    throw Error("invalid_security_audit_account_bindings");
  const ids=/^[A-Za-z0-9_.:-]{1,128}$/;
  const entries=Object.entries(bindings);
  if (entries.some(([supplier,procurement])=>!ids.test(supplier)||typeof procurement!=="string"||!ids.test(procurement)))
    throw Error("invalid_security_audit_account_bindings");
  return new Map(entries);
}
