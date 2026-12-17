import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {AssetsService} from '../../src/runtime/assets.ts';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';
import {Database} from '../../src/data/database.ts';
import {migrateComponent} from '../../src/data/migrations/runner.ts';
import {PgGenerationStore} from '../../src/data/repositories/generation-reviews.ts';
import {GenerationReviews} from '../../src/business/product/generation-reviews.ts';
import {adminOperationMethods} from '../../src/runtime/product-operations-admin.ts';
import {PgCaseEnrichment} from '../../src/data/cases/enrichment.ts';
import {CaseEnrichment} from '../../src/business/cases/enrichment.ts';

test('generation privacy and versioning, report targets and atomic dispositions',async()=>{
    const cluster=await localCaseDatabase(),db=new Database(cluster.config);
    try {
        await db.migrate();
        await db.transaction(c=>migrateComponent(c,'product',db.schema));
        await db.transaction(c=>migrateComponent(c,'sessions',db.schema));
        await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('owner','t','1'),('other','t','2'),('otherTenant','u','3')");
        await db.query('UPDATE case_archive_settings SET enabled=true');
        const sign=(key:string)=>'signed:'+key;
        const stored:string[]=[];
        const assets=new AssetsService(db,{put:async(k)=>{stored.push(k);},delete:async()=>{},sign},'https://unused.invalid');
        const encoded=(await sharp({create:{width:2,height:3,channels:4,background:'red'}}).png().toBuffer()).toString('base64');
        await assert.rejects(assets.stageGeneration('u','owner','private-stage-wrong',encoded),{code:'account_unavailable'});
        const image=(await assets.stageGeneration('t','owner','private-stage-right',encoded)).id;
        await assert.rejects(assets.resolve({id:'owner'},image),{code:'asset_not_found'});
        const service=new GenerationReviews(new PgGenerationStore(db),sign);
        const input={tenant_id:'t',account_id:'owner',source_id:'origin',source_version:1,generated_text:'private',generated_images:[image]};
        const visible=(await assets.upload({id:'owner'},'visible-input-key',{data:encoded})).id;
        await assert.rejects(service.submit('t',{...input,generated_images:[visible]}),{code:'invalid_asset'});
        await assert.rejects(service.submit('u',input),{code:'permission_denied'});
        await assert.rejects(service.submit('t',{...input,account_id:'other'}),{code:'invalid_asset'});
        const first=await service.submit('t',input);
        assert.equal((await service.submit('t',input)).id,first.id);
        await assert.rejects(service.submit('t',{...input,generated_text:'conflict'}),{code:'idempotency_conflict'});
        const submitted=await service.submit('t',{...input,source_version:2});
        const inbox=(owner:string)=>service.inbox(owner,{});
        assert.deepEqual((await inbox('owner')).items,[]);
        const enrichment=new CaseEnrichment(new PgCaseEnrichment(db),sign);
        assert.deepEqual(await enrichment.load('review',[submitted.id],'u'),[]);
        assert.equal((await enrichment.load('review',[submitted.id],'t'))[0].review_assets![image].url,sign(stored[0]));
        const cmd=(id:string,body:object,key:string,report=false,tenant='t',role='dealer')=>adminOperationMethods.adminHandle.call({
            db,event:async()=>{},
        },{actor:{id:'moderator',role,tenant_id:tenant},method:'POST',
            path:'/admin/v1/product/'+(report?'reports/'+id+'/resolve':'reviews/'+id+'/decision'),requestId:key,body});
        const release={status:'approved',action:'release'};
        await assert.rejects(cmd(submitted.id,release,'wrong-tenant',false,'u'),{code:'not_found'});
        const accepted=await cmd(submitted.id,release,'same-release');
        assert.equal((await cmd(submitted.id,release,'same-release')).id,accepted.id);
        await assert.rejects(cmd(first.id,release,'old-release'),{code:'already_decided'});
        assert.deepEqual((await db.query(`SELECT source_version::int AS version,status FROM generation_reviews
            WHERE account_id='owner' AND source_id='origin' ORDER BY source_version`)).rows,
            [{version:1,status:'cancelled'},{version:2,status:'approved'}]);
        assert.deepEqual((await inbox('owner')).items.map(item=>item.id),[submitted.id]);
        assert.equal((await inbox('owner')).items[0].images[0].url,sign(stored[0]));
        assert.deepEqual((await inbox('other')).items,[]);
        assert.deepEqual((await inbox('otherTenant')).items,[]);
        assert.equal((await db.query("SELECT count(*)::int n FROM shared_works")).rows[0].n,0);
        const rejected=await service.submit('t',{...input,source_version:3});
        await cmd(rejected.id,{status:'rejected',reason:'declined'},'reject-v3');
        assert.equal((await inbox('owner')).items.length,1);
        await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status) VALUES('pub','owner','story','p','{}','public','approved')");
        await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES('rev','owner','work','pub',1,'{}','public')");
        await db.query("INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES('rr','other','publication','pub','owner','reason')");
        assert.equal((await db.query("SELECT target_review_id FROM product_reports WHERE id='rr'")).rows[0].target_review_id,'rev');
        await cmd('rr',{action:'reject_review',conclusion:'upheld',resolution:'declined'},'reject-target',true);
        assert.equal((await db.query("SELECT status FROM product_reviews WHERE id='rev'")).rows[0].status,'rejected');
        assert.equal((await db.query("SELECT visibility FROM shared_works WHERE id='pub'")).rows[0].visibility,'public');
        await db.query("INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES('rc','other','publication','pub','owner','reason')");
        await db.query("UPDATE accounts SET product_status='deactivated' WHERE id='owner'");
        const disposition={action:'hide_suspend',conclusion:'upheld',resolution:'confirmed'};
        await assert.rejects(cmd('rc',disposition,'missing-grant',true,'t','admin'),{code:'permission_denied'});
        await assert.rejects(cmd('rc',disposition,'combo-failed',true),{code:'account_unavailable'});
        assert.equal((await db.query("SELECT visibility FROM shared_works WHERE id='pub'")).rows[0].visibility,'public');
        assert.equal((await db.query("SELECT status FROM product_reports WHERE id='rc'")).rows[0].status,'open');
        await db.query("UPDATE accounts SET product_status='active' WHERE id='owner'");
        await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES('new-review','owner','work','pub',2,'{}','public')");
        await assert.rejects(cmd('rc',disposition,'new-pending-version',true),{code:'revision_conflict'});
        await db.query("UPDATE product_reviews SET status='cancelled' WHERE id='new-review'");
        await db.query("INSERT INTO product_posts(id,account_id,text) VALUES('post','owner','first')");
        await db.query("INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES('rp','other','post','post','owner','reason')");
        await db.query("UPDATE product_posts SET text='changed' WHERE id='post'");
        await assert.rejects(cmd('rp',{...disposition,action:'hide'},'changed-post',true),{code:'revision_conflict'});
        const resolved=await cmd('rc',disposition,'combo-complete',true);
        assert.deepEqual(resolved.action_results.map(x=>x.action),['hide','suspend']);
        assert.equal((await db.query("SELECT visibility FROM shared_works WHERE id='pub'")).rows[0].visibility,'private');
        assert.equal((await db.query("SELECT product_status FROM accounts WHERE id='owner'")).rows[0].product_status,'suspended');
        assert.equal((await db.query("SELECT conclusion FROM product_reports WHERE id='rc'")).rows[0].conclusion,'upheld');
    } finally { await db.close();await cluster.close(); }
});
