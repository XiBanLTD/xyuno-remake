import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * The moderation resources of the product admin: reviews, publications, creators, reports, tickets, withdrawals, participations and
 * earnings. Each is read as a list and a detail and changed by one write. The tests go through `adminHandle` with raw paths, so they
 * pin which operation a path names, the order of its checks, tenant scope and the effect on the database.
 */
async function seed(f) {
 const {db} = f;
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{}'),('mate','tenant','mate','{}'),('mate2','tenant','mate2','{}'),('stranger','other','stranger','{}')");
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('work','author','character','原稿','{}'),('fwork','stranger','character','外稿','{}')");
 const publication = async (id, account, work, review, visibility = 'private', moderation = 'pending') => {
  await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status) VALUES($1,$2,$3,'character','原稿','{}',$4,$5)", [id, account, work, visibility, moderation]);
  if (review) await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility,status) VALUES($1,$2,$3,$4,1,$5,'public','pending')",
   [review, account, work, id, JSON.stringify({kind: 'character', name: '审核稿', content: {introduction: '简介'}})]);
 };
 await publication('pub', 'author', 'work', 'review');
 await publication('fpub', 'stranger', 'fwork', 'freview');
 await db.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('creator','author','申请','pending'),('fcreator','stranger','外','pending')");
 await db.query("INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason,status) VALUES('report','mate','post','post1','author','违规','open'),('freport','stranger','post','post2','stranger','外','open')");
 await db.query("INSERT INTO product_tickets(id,account_id,subject,status) VALUES('ticket','author','主题','open'),('fticket','stranger','外','open')");
 await db.query("INSERT INTO product_ticket_messages(id,ticket_id,author_id,author_role,text) VALUES('m1','ticket','author','user','你好')");
 await db.query("INSERT INTO product_withdrawals(id,account_id,amount,status) VALUES('withdrawal','author',23,'pending'),('fwithdrawal','stranger',5,'pending')");
 await db.query("INSERT INTO product_activities(id,tenant_id,title) VALUES('activity','tenant','活动')");
 await db.query("INSERT INTO product_participations(id,activity_id,account_id,review_status) VALUES('part','activity','author','pending'),('fpart','activity','stranger','pending')");
 await db.query("INSERT INTO product_orders(id,account_id,product_id,snapshot,status) VALUES('paid','author','p','{}','paid'),('fpaid','stranger','p','{}','paid')");
 await db.query("INSERT INTO product_earnings(id,account_id,order_id,amount,available_at,status) VALUES('earning','author','paid',12,now()-interval '8 days','pending'),('fearning','stranger','fpaid',12,now()-interval '8 days','pending')");
}
const kinds = {reviews: ['review', 'freview'], creators: ['creator', 'fcreator'], reports: ['report', 'freport'], tickets: ['ticket', 'fticket'],
 withdrawals: ['withdrawal', 'fwithdrawal'], participations: ['part', 'fpart'], earnings: ['earning', 'fearning']};
test('each resource lists and reads its own rows inside the operator tenant', async t => {
 const f = await adminFixture(t);
 await seed(f);
 for (const [kind, [own, foreign]] of Object.entries(kinds)) {
  assert.deepEqual((await f.call('/' + kind)).items.map(i => i.id), [own], kind + ' tenant list');
  assert.deepEqual((await f.call('/' + kind, {who: f.other})).items.map(i => i.id), [foreign], kind + ' other tenant list');
  assert.deepEqual((await f.call('/' + kind, {who: f.root})).items.map(i => i.id).sort(), [own, foreign].sort(), kind + ' superadmin list');
  const detail = await f.call('/' + kind + '/' + own);
  assert.equal(detail.id, own, kind + ' detail');
  assert.equal(detail.size_summary?.source, kind === 'reviews' ? 'review_snapshot' : undefined, kind + ' size summary only for reviews');
  await assert.rejects(f.call('/' + kind + '/' + foreign), {code: 'not_found'}, kind + ' foreign detail');
  await assert.rejects(f.call('/' + kind + '/missing'), {code: 'not_found'}, kind + ' missing detail');
  assert.equal((await f.call('/' + kind + '/' + foreign, {who: f.root})).id, foreign, kind + ' superadmin detail');
  assert.equal((await f.call('/' + kind, {query: 'limit=1'})).next_cursor, null);
 }
 const overview = await f.call('/overview');
 assert.deepEqual(Object.fromEntries(Object.keys(kinds).map(k => [k, overview[k]])), Object.fromEntries(Object.keys(kinds).map(k => [k, 1])));
 assert.deepEqual(overview.pending, {tickets: 1, earnings: 1, withdrawals: 1, participations: 1});
 assert.equal((await f.call('/overview', {who: f.root})).reviews, 2);
 assert.equal((await f.call('/overview', {who: f.other})).reviews, 1);
});
test('lists take the status filter of their kind and page with a cursor', async t => {
 const f = await adminFixture(t);
 await seed(f);
 await f.db.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('creator2','mate','二','approved'),('creator3','mate2','三','rejected')");
 const ids = async (query, kind = 'creators') => (await f.call('/' + kind, {query})).items.map(i => i.id).sort();
 assert.deepEqual(await ids(''), ['creator', 'creator2', 'creator3']);
 assert.deepEqual(await ids('status=approved'), ['creator2']);
 assert.deepEqual(await ids('statuses=approved,rejected'), ['creator2', 'creator3']);
 assert.deepEqual(await ids('statuses=all'.replace('all', 'pending')), ['creator']);
 assert.deepEqual(await ids('status=nothing'), []);
 await assert.rejects(f.call('/creators', {query: 'statuses=shipped'}), {code: 'invalid_filter'});
 await assert.rejects(f.call('/creators', {query: 'statuses=pending&status=pending'}), {code: 'invalid_filter'});
 const first = await f.call('/creators', {query: 'limit=2'});
 assert.equal(first.items.length, 2);
 assert.ok(first.next_cursor);
 const second = await f.call('/creators', {query: 'limit=2&cursor=' + first.next_cursor});
 assert.deepEqual([...first.items, ...second.items].map(i => i.id).sort(), ['creator', 'creator2', 'creator3']);
 assert.equal(second.next_cursor, null);
 // Faceted cursors are bound to the selection that made them.
 const faceted = await f.call('/creators', {query: 'statuses=pending,approved,rejected&limit=1'});
 assert.match(faceted.next_cursor, /^f\.[0-9a-f]{24}\./);
 await assert.rejects(f.call('/creators', {query: 'statuses=pending&limit=1&cursor=' + faceted.next_cursor}), {code: 'invalid_pagination'});
 assert.equal((await f.call('/creators', {query: 'statuses=pending,approved,rejected&limit=1&cursor=' + faceted.next_cursor})).items.length, 1);
 // Sorted lists keep their sort in the cursor.
 const sorted = await f.call('/creators', {query: 'sort=status:desc&limit=1'});
 assert.match(sorted.next_cursor, /^s\./);
 assert.equal((await f.call('/creators', {query: 'sort=status:desc&limit=1&cursor=' + sorted.next_cursor})).items.length, 1);
 await assert.rejects(f.call('/creators', {query: 'sort=status:asc&limit=1&cursor=' + sorted.next_cursor}), {code: 'invalid_pagination'});
 // Reviews filter by search and visibility, reports by target type.
 assert.deepEqual((await f.call('/reviews', {query: 'q=none'})).items, []);
 assert.deepEqual((await f.call('/reviews', {query: 'visibilities=public'})).items.map(i => i.id), ['review']);
 assert.deepEqual((await f.call('/reviews', {query: 'visibilities=unlisted'})).items, []);
 assert.deepEqual((await f.call('/reports', {query: 'filter_target_type=post'})).items.map(i => i.id), ['report']);
 assert.deepEqual((await f.call('/reports', {query: 'filter_target_type=account'})).items, []);
 assert.deepEqual((await f.call('/tickets', {query: 'status=closed'})).items, []);
 assert.deepEqual((await f.call('/tickets', {query: 'filter_is_read=false'})).items.map(i => i.id), ['ticket']);
});
test('a ticket detail marks it read and pages its messages; the list has its own cursor and tenant check', async t => {
 const f = await adminFixture(t);
 await seed(f);
 assert.equal((await f.call('/tickets')).items[0].is_read, false);
 assert.equal((await f.one("SELECT operator_read_at FROM product_tickets WHERE id='ticket'")).operator_read_at, null);
 const detail = await f.call('/tickets/ticket', {query: 'message_limit=1'});
 assert.equal(detail.is_read, true);
 assert.deepEqual(detail.messages.map(m => m.id), ['m1']);
 assert.equal(detail.messages_has_more, false);
 assert.notEqual((await f.one("SELECT operator_read_at FROM product_tickets WHERE id='ticket'")).operator_read_at, null);
 assert.equal((await f.call('/tickets')).items[0].is_read, true);
 assert.deepEqual((await f.call('/tickets/ticket')).messages.map(m => m.id), ['m1'], 'the default message limit applies');
 await assert.rejects(f.call('/tickets/ticket', {query: 'message_cursor=nothing&message_limit=1'}), {code: 'invalid_pagination'});
 // A foreign ticket detail is refused before it is marked read.
 await assert.rejects(f.call('/tickets/fticket'), {code: 'not_found'});
 assert.equal((await f.one("SELECT operator_read_at FROM product_tickets WHERE id='fticket'")).operator_read_at, null);
 await assert.rejects(f.call('/tickets', {query: 'tenant_id=other'}), {code: 'permission_denied'});
 assert.deepEqual((await f.call('/tickets', {query: 'tenant_id=tenant'})).items.map(i => i.id), ['ticket']);
 assert.deepEqual((await f.call('/tickets', {who: f.root, query: 'tenant_id=other'})).items.map(i => i.id), ['fticket']);
 await assert.rejects(f.call('/tickets', {query: 'cursor=bad'}), {code: 'invalid_pagination'});
 // The asset of a ticket needs the ticket in scope, then a ready asset referenced by one of its messages.
 await assert.rejects(f.call('/tickets/fticket/assets/a1'), {code: 'not_found'});
 await assert.rejects(f.call('/tickets/ticket/assets/a1'), {code: 'not_found'});
 await f.db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES('a1','author','key-1','ready',1,1,1)");
 await f.db.query("UPDATE product_ticket_messages SET attachments='[\"a1\"]'::jsonb WHERE id='m1'");
 await f.db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES('a1','author','support','m1')");
 await assert.rejects(f.call('/tickets/ticket/assets/a1'), {code: 'assets_unavailable'});
});
test('a publication is listed with its review fields, read by id and counted for stats inside the tenant', async t => {
 const f = await adminFixture(t);
 await seed(f);
 await f.db.query("UPDATE shared_works SET visibility='public',moderation_status='approved' WHERE id IN ('pub','fpub')");
 const list = await f.call('/publications');
 assert.deepEqual(list.items.map(i => [i.id, i.publication_id, i.status]), [['pub', 'pub', 'published']]);
 assert.equal(list.items[0].snapshot.name, '原稿');
 assert.ok(list.size_summary);
 assert.deepEqual((await f.call('/publications', {who: f.root})).items.map(i => i.id).sort(), ['fpub', 'pub']);
 assert.equal((await f.call('/publications/pub')).id, 'pub');
 await assert.rejects(f.call('/publications/fpub'), {code: 'not_found', message: '作品不存在或无权访问。'});
 await assert.rejects(f.call('/publications/missing'), {code: 'not_found'});
 assert.equal((await f.call('/publications/fpub', {who: f.root})).id, 'fpub');
 assert.deepEqual((await f.call('/publications', {query: 'status=withdrawn'})).items, []);
 await assert.rejects(f.call('/publications', {query: 'status=weird'}), {code: 'invalid_field'});
 assert.deepEqual((await f.call('/publications', {query: 'statuses=withdrawn,published'})).items.map(i => i.id), ['pub']);
 await assert.rejects(f.call('/publications', {query: 'q=' + 'x'.repeat(201)}), {code: 'invalid_field'});
 const stats = await f.call('/publications/pub/stats');
 assert.deepEqual(Object.keys(stats).sort(), ['collections', 'conversation_turns', 'heat', 'likes', 'publication_id', 'refreshed_at']);
 assert.equal(stats.publication_id, 'pub');
 await assert.rejects(f.call('/publications/fpub/stats'), {code: 'not_found', message: '作品不存在或不在当前运营范围内。'});
 assert.equal((await f.call('/publications/fpub/stats', {who: f.root})).publication_id, 'fpub');
 assert.equal(f.snapshots.at(-1).readOnlySnapshot, false);
});
test('writes keep their own check order: body before ownership before state', async t => {
 const f = await adminFixture(t);
 await seed(f);
 const post = (path, body, options = {}) => f.call(path, {method: 'POST', body, ...options});
 // Creators
 await assert.rejects(post('/creators/missing/decision', {status: 'maybe'}), {code: 'invalid_field'});
 await assert.rejects(post('/creators/missing/decision', {status: 'approved', extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/creators/missing/decision', {status: 'approved'}), {code: 'not_found'});
 await assert.rejects(post('/creators/fcreator/decision', {status: 'approved'}), {code: 'not_found'});
 const creator = await post('/creators/creator/decision', {status: 'rejected', reason: '不符'});
 assert.equal(creator.status, 'rejected');
 assert.equal(creator.reviewed_by, 'operator');
 assert.equal((await f.one("SELECT count(*)::int n FROM product_events WHERE kind='creator_reviewed' AND resource_id='creator'")).n, 1);
 await assert.rejects(post('/creators/creator/decision', {status: 'approved'}), {code: 'already_decided'});
 assert.equal((await post('/creators/fcreator/decision', {status: 'approved'}, {who: f.root})).status, 'approved');
 // Participations
 await assert.rejects(post('/participations/missing/decision', {status: 'x'}), {code: 'invalid_field'});
 await assert.rejects(post('/participations/missing/decision', {status: 'approved'}), {code: 'not_found'});
 await assert.rejects(post('/participations/fpart/decision', {status: 'approved'}), {code: 'not_found'});
 const part = await post('/participations/part/decision', {status: 'approved', reason: '符合'});
 assert.equal(part.review_status, 'approved');
 assert.equal((await f.one("SELECT count(*)::int n FROM product_events WHERE kind='activity_reviewed'")).n, 1);
 await assert.rejects(post('/participations/part/decision', {status: 'rejected'}), {code: 'already_decided'});
 // Reports
 await assert.rejects(post('/reports/missing/resolve', {}), {code: 'invalid_field'});
 await assert.rejects(post('/reports/missing/resolve', {resolution: '处理', action: 'burn'}), {code: 'invalid_field'});
 await assert.rejects(post('/reports/missing/resolve', {resolution: '处理'}), {code: 'not_found'});
 await assert.rejects(post('/reports/freport/resolve', {resolution: '处理'}), {code: 'not_found'});
 const report = await post('/reports/report/resolve', {resolution: '已处理'});
 assert.equal(report.status, 'resolved');
 assert.equal(report.resolution, '已处理');
 assert.equal((await f.one("SELECT count(*)::int n FROM product_events WHERE kind='report_resolved'")).n, 1);
 await assert.rejects(post('/reports/report/resolve', {resolution: '再次'}), {code: 'already_decided'});
 // Withdrawals
 await assert.rejects(post('/withdrawals/missing/decision', {status: 'x'}), {code: 'invalid_field'});
 await assert.rejects(post('/withdrawals/missing/decision', {status: 'approved'}), {code: 'not_found'});
 await assert.rejects(post('/withdrawals/fwithdrawal/decision', {status: 'approved'}), {code: 'not_found'});
 const withdrawal = await post('/withdrawals/withdrawal/decision', {status: 'approved'});
 assert.equal(withdrawal.status, 'completed');
 await assert.rejects(post('/withdrawals/withdrawal/decision', {status: 'rejected'}), {code: 'already_decided'});
 // Earnings take no body and report a repeat as a replay
 await assert.rejects(post('/earnings/earning/settle', {x: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/earnings/missing/settle', {}), {code: 'not_found'});
 await assert.rejects(post('/earnings/fearning/settle', {}), {code: 'not_found'});
 assert.equal((await post('/earnings/earning/settle', {})).status, 'settled');
 assert.equal((await post('/earnings/earning/settle', {})).replay, true);
 // The method is not part of the choice of write: PATCH decides like POST.
 await f.db.query("INSERT INTO product_creators(id,account_id,statement,status) VALUES('creator-p','mate','p','pending')");
 assert.equal((await f.call('/creators/creator-p/decision', {method: 'PATCH', body: {status: 'approved'}})).status, 'approved');
});
test('review decisions cover publications and generation reviews, and a takedown needs POST', async t => {
 const f = await adminFixture(t);
 await seed(f);
 const post = (path, body, options = {}) => f.call(path, {method: 'POST', body, ...options});
 await assert.rejects(post('/reviews/missing/decision', {status: 'x'}), {code: 'invalid_field'});
 await assert.rejects(post('/reviews/missing/decision', {status: 'approved', age_rating: 'weird'}), {code: 'invalid_field'});
 await assert.rejects(post('/reviews/missing/decision', {status: 'rejected', action: 'release'}), {code: 'invalid_action'});
 await assert.rejects(post('/reviews/review/decision', {status: 'approved', action: 'release'}), {code: 'invalid_action'}, 'a work review has no release');
 await assert.rejects(post('/reviews/missing/decision', {status: 'approved'}), {code: 'not_found'});
 await assert.rejects(post('/reviews/freview/decision', {status: 'approved'}), {code: 'not_found'});
 assert.equal((await post('/reviews/review/decision', {status: 'rejected', reason: '不合格'})).status, 'rejected');
 assert.equal((await f.one("SELECT moderation_status FROM shared_works WHERE id='pub'")).moderation_status, 'rejected');
 await assert.rejects(post('/reviews/review/decision', {status: 'approved'}), {code: 'already_decided'});
 // A gen_ id is a generation review: scoped by the account tenant, released only with output.
 await f.db.query("INSERT INTO generation_reviews(id,account_id,source_id,source_version,generated_text,status) VALUES('gen_1','author','src',1,'生成的文字','pending'),('gen_2','author','src2',1,'','pending'),('gen_f','stranger','src3',1,'外','pending')");
 await assert.rejects(post('/reviews/gen_missing/decision', {status: 'rejected', reason: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/reviews/gen_f/decision', {status: 'rejected', reason: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/reviews/gen_1/decision', {status: 'approved'}), {code: 'invalid_action'});
 await assert.rejects(post('/reviews/gen_2/decision', {status: 'approved', action: 'release'}), {code: 'invalid_action'});
 await assert.rejects(post('/reviews/gen_1/decision', {status: 'rejected'}), {code: 'invalid_field'});
 const released = await post('/reviews/gen_1/decision', {status: 'approved', action: 'release'});
 assert.equal(released.status, 'approved');
 assert.equal((await f.one("SELECT count(*)::int n FROM product_events WHERE kind='generation_reviewed'")).n, 1);
 await assert.rejects(post('/reviews/gen_1/decision', {status: 'rejected', reason: 'again'}), {code: 'already_decided'});
 assert.equal((await post('/reviews/gen_2/decision', {status: 'rejected', reason: '空'})).status, 'rejected');
 // Takedown: POST only, the body is checked before the publication is looked up.
 await f.db.query("UPDATE shared_works SET visibility='public',moderation_status='approved' WHERE id IN ('pub','fpub')");
 await assert.rejects(f.call('/publications/pub/takedown', {method: 'PATCH', body: {revision: 0, reason: 'x'}}), {code: 'method_not_allowed', status: 405}); // Q13/D3 用户 2026-12-28 授权：入口表 405
 await assert.rejects(post('/publications/missing/takedown', {revision: 'x', reason: 'x'}), {code: 'invalid_amount'});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0}), {code: 'invalid_field'});
 // Q13/D3 用户 2026-12-28 授权（T16-3）：空白原因先判空，返回 reason_required；其后才做长度校验（invalid_field）。
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: '  '}), {code: 'reason_required', status: 400, message: '请填写下架原因。'});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: ''}), {code: 'reason_required', status: 400});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: 'x'.repeat(2001)}), {code: 'invalid_field', status: 400});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: 5}), {code: 'invalid_field', status: 400});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: 'x', extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/publications/missing/takedown', {revision: 0, reason: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/publications/fpub/takedown', {revision: 0, reason: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/publications/pub/takedown', {revision: 9, reason: 'x'}), {code: 'revision_conflict'});
 const taken = await post('/publications/pub/takedown', {revision: 0, reason: '违规'});
 assert.equal(taken.moderation_status, 'taken_down');
 assert.equal(taken.reason, '违规');
 assert.equal((await post('/publications/fpub/takedown', {revision: 0, reason: '违规'}, {who: f.root})).moderation_status, 'taken_down');
});
test('ticket writes choose by the third segment: reply, decision and review archive', async t => {
 const f = await adminFixture(t);
 await seed(f);
 const post = (path, body, options = {}) => f.call(path, {method: 'POST', body, ...options});
 await assert.rejects(post('/tickets/missing/messages', {}), {code: 'invalid_field'});
 await assert.rejects(post('/tickets/missing/messages', {text: 'x', extra: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/tickets/missing/messages', {text: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/tickets/fticket/messages', {text: 'x'}), {code: 'not_found'});
 const reply = await post('/tickets/ticket/messages', {text: '您好'});
 assert.equal(reply.text, '您好');
 assert.equal((await f.one("SELECT status FROM product_tickets WHERE id='ticket'")).status, 'answered');
 assert.equal((await f.one("SELECT count(*)::int n FROM product_events WHERE kind='support_reply'")).n, 1);
 // ensure-review takes no body and needs the case archive.
 await assert.rejects(post('/tickets/ticket/ensure-review', {x: 1}), {code: 'unknown_field'});
 await assert.rejects(post('/tickets/missing/ensure-review', {}), {code: 'not_found'});
 await assert.rejects(post('/tickets/ticket/ensure-review', {}), {code: 'case_archive_required'});
 // decision needs the review attempt of the case and a reason.
 await assert.rejects(post('/tickets/ticket/decision', {status: 'approved'}), {code: 'reason_required'});
 await assert.rejects(post('/tickets/missing/decision', {status: 'approved', reason: 'x'}), {code: 'not_found'});
 await assert.rejects(post('/tickets/ticket/decision', {status: 'approved', reason: 'x'}), {code: 'workflow_decision_required'});
 await assert.rejects(post('/tickets/ticket/decision', {status: 'approved', reason: 'x'}, {expectedCaseAttempt: 'attempt'}), {code: 'case_superseded'});
 await f.db.query("UPDATE product_tickets SET review_attempt_id='attempt' WHERE id='ticket'");
 const decided = await post('/tickets/ticket/decision', {status: 'approved', reason: '通过'}, {expectedCaseAttempt: 'attempt'});
 assert.deepEqual([decided.id, decided.status, decided.conclusion, decided.reason], ['ticket', 'closed', 'approved', '通过']);
 assert.match((await f.one("SELECT text FROM product_ticket_messages WHERE id=$1", [decided.message_id])).text, /^审核通过：通过$/);
 await assert.rejects(post('/tickets/ticket/messages', {text: '关闭后'}), {code: 'ticket_closed'});
 await assert.rejects(post('/tickets/ticket/ensure-review', {}), {code: 'ticket_closed'});
 await assert.rejects(post('/tickets/ticket/decision', {status: 'approved', reason: 'x'}, {expectedCaseAttempt: 'attempt'}), {code: 'ticket_closed'});
});
