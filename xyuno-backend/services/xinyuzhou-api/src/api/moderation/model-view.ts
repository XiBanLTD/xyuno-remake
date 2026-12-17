import { modelGuardrailView } from '../../business/moderation/model-view.js';
import { legacyAsync } from '../failures.js';

export function modelGuardrailAdminView(...args: Parameters<typeof modelGuardrailView>) {
  return legacyAsync(() => modelGuardrailView(...args));
}
