import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardRange} from '../../src/business/product/dashboard.js';

test('custom dashboard ranges accept exactly 92 days and reject anything longer',()=>{
    const from='2026-08-01T00:00:00.000Z',day=86400000;
    const to=(ms:number)=>new Date(Date.parse(from)+ms).toISOString();
    const exact=dashboardRange({range:'custom',from,to:to(92*day)});
    assert.equal(exact.to.getTime()-exact.from.getTime(),92*day);
    assert.throws(()=>dashboardRange({range:'custom',from,to:to(92*day+1)}),{code:'range_too_large'});
    assert.throws(()=>dashboardRange({range:'custom',from,to:from}),{code:'invalid_range'});
    assert.throws(()=>dashboardRange({range:'custom',from:'x',to:to(day)}),{code:'invalid_range'});
    for(const value of ['24h','7d','30d','90d']) assert.equal(dashboardRange({range:value}).value,value);
});
