import { appPath } from '../../../../packages/web-shared/src/paths';
import { defineAsyncComponent, defineComponent, h, shallowRef, type AsyncComponentLoader } from 'vue';

const Loading = defineComponent(() => () => h('section', { class: 'empty-state glass', role: 'status' }, '页面加载中…'));
const Failed = defineComponent({
  emits: ['retry'],
  setup(_, { emit }) {
    return () => h('section', { class: 'empty-state glass', role: 'alert' }, [
      h('h2', '页面暂时无法加载'),
      h('p', '请检查网络后重试，已保存的内容不受影响。'),
      h('button', { class: 'button primary', onClick: () => emit('retry') }, '重试加载'),
    ]);
  },
});

// Lazy route failures must render a recovery UI instead of an empty comment.
export function defineRouteView(name: string, loader: AsyncComponentLoader) {
  return defineComponent({
    setup() {
      let failedUrl = '';
      let retryNumber = 0;
      const load: AsyncComponentLoader = async () => {
        try {
          // Browsers cache rejected module imports. Recreating the Vue wrapper
          // alone cannot retry a failed download, so retry only this route's
          // same-origin module URL with a new cache key (never another module).
          if (failedUrl) {
            const url = new URL(failedUrl);
            url.searchParams.set('route_retry', String(++retryNumber));
            return await import(/* @vite-ignore */ url.href);
          }
          return await loader();
        } catch (error) {
          const match = String((error as Error).message).match(/https?:\/\/[^\s"']+/);
          if (match) {
            const url = new URL(match[0]);
            const file = url.pathname.split('/').at(-1) || '';
            if (url.origin === location.origin && url.pathname.startsWith(appPath('/')) &&
                (file === name + '.vue' || (file.startsWith(name + '-') && file.endsWith('.js'))))
              failedUrl = url.href;
          }
          throw error;
        }
      };
      const create = () => defineAsyncComponent({
        loader: load, delay: 150, timeout: 15000,
        loadingComponent: Loading, errorComponent: Failed,
        onError(_error, retry, fail, attempts) {
          if (attempts < 2) setTimeout(retry, 250);
          else fail();
        },
      });
      const view = shallowRef(create());
      return () => h(view.value, { onRetry: () => { view.value = create(); } });
    },
  });
}
