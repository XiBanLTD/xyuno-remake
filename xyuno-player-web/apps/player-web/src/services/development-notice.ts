import { notify } from '../../../../packages/web-shared/src/store';

export const DEVELOPMENT_NOTICE = '该功能即将上线，敬请期待';
export function showDevelopmentNotice() {
  notify(DEVELOPMENT_NOTICE);
}
