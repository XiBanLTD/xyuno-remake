import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
vi.mock('@tanstack/react-router', () => ({ Link: ({ search, children }: { search: {record:string}; children: React.ReactNode }) => <a href={'/accounts?record=' + search.record}>{children}</a> }));
import { ReportIdentities } from '../live/shared/operations/report-identities';

test('report target and reporter link to their own account identities', () => {
  const html = renderToStaticMarkup(<ReportIdentities row={{account_id:'report03_reporter_1', target_account_id:'report03_author_1', upstream_user_id:'report03_author_1'}} />);
  expect(html).toContain('被举报账号：');
  expect(html).toContain('href="/accounts?record=report03_author_1">report03_author_1</a>');
  expect(html).toContain('举报人：');
  expect(html).toContain('href="/accounts?record=report03_reporter_1">report03_reporter_1</a>');
});

test('missing target never inherits reporter or upstream identity', () => {
  const html = renderToStaticMarkup(<ReportIdentities row={{account_id:'reporter', upstream_user_id:'author'}} />);
  expect(html).toContain('被举报账号：</span><span>未提供</span>');
  expect(html).not.toContain('record=author');
  expect((html.match(/<a /g) || [])).toHaveLength(1);
});
