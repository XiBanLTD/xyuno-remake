import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ListToolbar } from '../components/shared/list-layout';
import { ListToolbarLayout } from '@xinyuzhou/admin-ui';

it('preserves service toolbar grouping, children and optional ordered controls', () => {
  const html = renderToStaticMarkup(<ListToolbar refresh={<button type="button">刷新</button>} editor={<button type="button">编辑列</button>}><input aria-label="搜索" /></ListToolbar>);
  expect(html).toContain('aria-label="列表工具栏" role="group"');
  expect(html.indexOf('搜索')).toBeLessThan(html.indexOf('刷新'));
  expect(html.indexOf('刷新')).toBeLessThan(html.indexOf('编辑列'));
  const empty = renderToStaticMarkup(<ListToolbar><span>筛选</span></ListToolbar>);
  expect(empty.match(/<div/g)).toHaveLength(1);
  expect(renderToStaticMarkup(<ListToolbarLayout controls={<button type="button">操作</button>} />)).toContain('flex-wrap');
  expect(renderToStaticMarkup(<ListToolbar editor={<span>列</span>}>{null}</ListToolbar>)).toContain('列');
  expect(renderToStaticMarkup(<ListToolbar refresh={<span>刷新</span>}>{null}</ListToolbar>)).toContain('刷新');
});
