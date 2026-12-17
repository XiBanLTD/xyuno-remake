import { describe, it, expect } from 'vitest';
import { accountRiskReason } from './risk-source';
const query = {record:'a',tenant_id:'t',risk_review_id:'r',audit_record_id:'s'};
const account = {id:'a',tenant_id:'t'};
const review = {id:'r',account_id:'a',tenant_id:'t',audit_record_id:'s',state:'confirmed',direction:'input',counts_as_user_violation:true,evidence:{input_attribution:'current_user'}};
describe('account risk source identity', () => {
  it('accepts the confirmed current-user input for the exact identity', () => expect(accountRiskReason(query,account,review)).toBe(''));
  it.each([{id:'other'},{tenant_id:'other'}])('rejects mismatched account %o', patch => expect(accountRiskReason(query,{...account,...patch},review)).not.toBe(''));
  it.each([{id:'other'},{account_id:'other'},{tenant_id:'other'},{audit_record_id:'other'},{state:'pending'},{direction:'output'},{direction:undefined},{counts_as_user_violation:false},{evidence:null},{evidence:{input_attribution:'mixed_context'}}])('rejects unverified source %o', patch => expect(accountRiskReason(query,account,{...review,...patch})).not.toBe(''));
  it('rejects incomplete context', () => expect(accountRiskReason({...query,tenant_id:''},account,review)).not.toBe(''));
});

// Rendering an independent account detail must never imply a verified risk source.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountRiskSummary } from './risk-source';
it('does not render risk context for an independent account detail', () => {
  expect(renderToStaticMarkup(createElement(AccountRiskSummary, {row:account}))).toBe('');
});
import { suspensionRiskSource } from './risk-context';
import { customerForm } from './forms';
it('adds association only to the verified exact account suspension', () => {
 const spec = customerForm('accounts','停用账号',{id:'a',product_status:'active'});
 const body = spec.body({reason:'人工原因'});
 expect(suspensionRiskSource(query,'superadmin','v1',spec,body)).toEqual({risk_review_id:'r',audit_record_id:'s',tenant_id:'t'});
 expect(body.reason).toBe('人工原因');
 for (const [source,role,version,form] of [[undefined,'superadmin','v1',spec],[query,'admin','v1',spec],[query,'superadmin','v0',spec],[{...query,record:'other'},'superadmin','v1',spec],[query,'superadmin','v1',customerForm('accounts','启用账号',{id:'a'})],[query,'superadmin','v1',customerForm('accounts','批量停用',{},['a'])]] as const) {
   expect(suspensionRiskSource(source,role,version,form,body)).toBeUndefined();
 }
});

import { canSuspendRiskAccount } from './risk-context';
it('offers manual suspension only for the verified active customer identity', () => {
 const active = {...account,product_status:'active'};
 expect(canSuspendRiskAccount(query,active,'superadmin','v1')).toBe(true);
 for (const row of [{...active,id:'other'},{...active,tenant_id:'other'},{...active,product_status:'suspended'}]) expect(canSuspendRiskAccount(query,row,'superadmin','v1')).toBe(false);
 expect(canSuspendRiskAccount(undefined,active,'superadmin','v1')).toBe(false);
 expect(canSuspendRiskAccount(query,active,'admin','v1')).toBe(false);
 expect(canSuspendRiskAccount(query,active,'superadmin','v0')).toBe(false);
});
it('matches encoded account paths', () => {
 const source = {...query,record:'a/b'};
 const spec = customerForm('accounts','停用账号',{id:'a/b'});
 expect(suspensionRiskSource(source,'superadmin','v1',spec,spec.body({reason:'原因'}))).toBeDefined();
});
