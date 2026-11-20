import { notify } from '../store';

export const DEVELOPMENT_NOTICE = '该功能正在开发中';
export function showDevelopmentNotice() {
  notify(DEVELOPMENT_NOTICE);
}
