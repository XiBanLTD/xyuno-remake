// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { EntityLink } from './entity-link';
test('keeps authorized destination and attributes, with plain historical and missing references', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<EntityLink value="完整对象 ID" link={<a href="/accounts?record=exact&tenant_id=tenant" className="existing" aria-label="查看账号" />} />);
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/accounts?record=exact&tenant_id=tenant');
  expect(host.querySelector('a')?.className).toBe('existing');
  expect(host.querySelector('a')?.textContent).toBe('完整对象 ID');
  host.innerHTML = renderToStaticMarkup(<EntityLink value="历史对象" />);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('历史对象');
  host.innerHTML = renderToStaticMarkup(<EntityLink value=" " empty="无关联用户" link={<a href="/accounts" />} />);
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toBe('无关联用户');
});
