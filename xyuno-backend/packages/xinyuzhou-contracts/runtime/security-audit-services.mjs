/** Explicit text service registry: image and unknown codes never imply a text scene. */
export const auditInputServices = ['query_security_check', 'query_security_check_pro', 'query_security_check_cb', 'qwen_query_check', 'qwen_query_check_pro', 'bl_query_guard', 'bl_query_guard_pro'];
export const auditOutputServices = ['response_security_check', 'response_security_check_pro', 'response_security_check_cb', 'response_security_check_hp', 'qwen_response_check', 'qwen_response_check_pro', 'bl_response_guard', 'bl_response_guard_pro'];
export function auditRequestStage(serviceCode) {
    if (auditInputServices.includes(serviceCode)) return 'input';
    if (auditOutputServices.includes(serviceCode)) return 'output';
    return 'unknown';
}
