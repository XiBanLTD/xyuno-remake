import * as rules from '../../business/works/service.js';
import { legacyResult } from '../failures.js';
export const validateContent = (...args: Parameters<typeof rules.validateContent>) => legacyResult(() => rules.validateContent(...args));
export const validateCardBudget = (...args: Parameters<typeof rules.validateCardBudget>) => legacyResult(() => rules.validateCardBudget(...args));
export const validatePresentationSnapshot = (...args: Parameters<typeof rules.validatePresentationSnapshot>) => legacyResult(() => rules.validatePresentationSnapshot(...args));
export const validateAuthoringStyles = (...args: Parameters<typeof rules.validateAuthoringStyles>) => legacyResult(() => rules.validateAuthoringStyles(...args));
