import {expect,test} from 'vitest';
import {accountReturnSearch} from './account-return';
test('return restores filters and pagination but exact account identity overrides saved context',()=>{
 expect(accountReturnSearch({return_account_id:'u1',return_account_tenant:'t1',return_account_query:JSON.stringify({q:'林',cursor:'page2',model:'m',date_from:'2026-12-01',record:'wrong',tenant_id:'wrong',unexpected:12,risk_review_id:'secret',return_account_query:'nested',audit_record_id:'secret',token:'secret'})})).toEqual({q:'林',cursor:'page2',model:'m',date_from:'2026-12-01',record:'u1',tenant_id:'t1'});
});
test('malformed return context still opens exact account',()=>{
 for(const context of ['{','null','["x"]']) expect(accountReturnSearch({return_account_id:'u1',return_account_tenant:'t1',return_account_query:context})).toEqual({record:'u1',tenant_id:'t1'});
});
