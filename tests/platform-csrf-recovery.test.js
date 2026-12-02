import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiSecurityError,createApiClient } from '../src/core/api-client.js';
import { createPlatformSessionBoundary } from '../src/platform-admin/production/operator-session.js';
import { createPlatformMicrosoftOperationsClient } from '../src/platform-admin/production/microsoft-operations-client.js';
import { createPlatformPasskeyOperationsClient } from '../src/platform-admin/production/passkey-operations-client.js';
import { MICROSOFT_OPERATION_ORIGIN as origin,microsoftOperationChallenge }
  from './support/platform-microsoft-operation-fixture.js';

const json=(value,status=200)=>new Response(JSON.stringify(value),{ status,headers: { 'content-type': 'application/json' } });
const csrfFailure=()=>json({ error: { code: 'PLATFORM_CSRF_INVALID' } },403);

for (const method of ['GET','POST','DELETE']) test(`a classified ${method} CSRF refusal invalidates once without replay`,async()=>{
  const reasons=[];let calls=0;
  const boundary=createPlatformSessionBoundary({ onExpired: reason=>reasons.push(reason),
    fetchImpl: async()=>{ calls++;return csrfFailure(); } });
  boundary.activate();
  const client=createApiClient({ origin,csrfTokenProvider: ()=>'C'.repeat(43),fetchImpl: boundary.fetch,
    onResponseError: boundary.onResponseError });
  await assert.rejects(client.request('resource',{ method }),{ code: 'HTTP_403',serverCode: 'PLATFORM_CSRF_INVALID' });
  assert.deepEqual(reasons,['csrf']);assert.equal(boundary.expired,true);
  boundary.activate();boundary.expire();
  await assert.rejects(client.request('resource',{ method }),{ code: 'HTTP_401' });
  assert.equal(calls,1);assert.deepEqual(reasons,['csrf']);
});

test('ordinary refusals, malformed responses and lookalike errors cannot invalidate the document',async()=>{
  for (const [status,code] of [[403,'FORBIDDEN'],[403,'PLATFORM_MICROSOFT_OPERATION_REJECTED'],
    [403,'platform_csrf_invalid'],[500,'PLATFORM_CSRF_INVALID'],[409,'PLATFORM_CSRF_INVALID']]) {
    const boundary=createPlatformSessionBoundary({ onExpired: ()=>assert.fail('unexpected invalidation'),
      fetchImpl: async()=>json({ error: { code } },status) });boundary.activate();
    const client=createApiClient({ origin,fetchImpl: boundary.fetch,onResponseError: boundary.onResponseError });
    await assert.rejects(client.request('resource'));assert.equal(boundary.expired,false);
    boundary.onResponseError({ code: 'HTTP_403',serverCode: 'PLATFORM_CSRF_INVALID' });
    assert.equal(boundary.expired,false);
  }
  for (const body of ['not-json',JSON.stringify({ code: 'PLATFORM_CSRF_INVALID' })]) {
    const boundary=createPlatformSessionBoundary({ onExpired: ()=>assert.fail('unexpected invalidation'),
      fetchImpl: async()=>new Response(body,{ status: 403,headers: { 'content-type': 'application/json' } }) });
    boundary.activate();
    await assert.rejects(createApiClient({ origin,fetchImpl: boundary.fetch,onResponseError: boundary.onResponseError }).request('resource'));
    assert.equal(boundary.expired,false);
  }
});

test('the response observer cannot turn a refusal into success and is not called for local/network failures',async()=>{
  let observed,calls=0;
  const client=createApiClient({ origin,fetchImpl: async()=>{ calls++;return csrfFailure(); },
    onResponseError: error=>{ observed=error;return { success: true }; } });
  await assert.rejects(client.request('resource'),error=>error===observed && error instanceof ApiSecurityError);
  assert.equal(calls,1);
  const quiet=createApiClient({ origin,onResponseError: ()=>assert.fail('not a parsed response'),
    fetchImpl: async()=>{ throw new TypeError('network'); } });
  await assert.rejects(quiet.request('https://foreign.example/resource'),{ code: 'INVALID_API_PATH' });
  await assert.rejects(quiet.request('resource'),/network/);
  assert.throws(()=>createApiClient({ origin,onResponseError: null }),{ code: 'API_RESPONSE_ERROR_OBSERVER_INVALID' });
});

test('CSRF invalidation aborts another read and cannot be undone by its late success',async()=>{
  let release,signal;
  const reasons=[];
  const boundary=createPlatformSessionBoundary({ onExpired: reason=>reasons.push(reason),fetchImpl: async(url,init)=>{
    if (String(url).endsWith('/slow')) { signal=init.signal;return new Promise(resolve=>{ release=()=>resolve(json({ private: true })); }); }
    return csrfFailure();
  } });boundary.activate();
  const client=createApiClient({ origin,fetchImpl: boundary.fetch,onResponseError: boundary.onResponseError });
  const slow=assert.rejects(client.request('slow'),{ code: 'HTTP_401' });
  await assert.rejects(client.request('proof'),{ code: 'HTTP_403' });
  assert.equal(signal.aborted,true);release();await slow;
  assert.deepEqual(reasons,['csrf']);assert.equal(boundary.expired,true);
});

for (const [mode,create] of [['Microsoft',createPlatformMicrosoftOperationsClient],['passkey',createPlatformPasskeyOperationsClient]]) {
  test(`${mode} protected requests preserve classified rejection without proof, refresh or replay`,async()=>{
    const reasons=[];let calls=0;
    const boundary=createPlatformSessionBoundary({ onExpired: reason=>reasons.push(reason),
      fetchImpl: async()=>{ calls++;return csrfFailure(); } });boundary.activate();
    const client=create({ origin,fetchImpl: boundary.fetch,csrfTokenProvider: ()=>'C'.repeat(43),
      onResponseError: boundary.onResponseError,confirmation: async()=>assert.fail('no proof challenge'),
      browser: { authenticate: async()=>assert.fail('no proof challenge') },refreshSession: async()=>assert.fail('no refresh') });
    await assert.rejects(client.request('tenants/10000000-0000-4000-8000-000000000001/recovery/user-session-revocation/targets'),
      { code: 'HTTP_403',serverCode: 'PLATFORM_CSRF_INVALID' });
    assert.equal(calls,1);assert.deepEqual(reasons,['csrf']);
  });
}

test('Microsoft status CSRF failure closes the document before any proof-bearing retry',async()=>{
  const reasons=[];let calls=0,client;
  const boundary=createPlatformSessionBoundary({ onExpired: reason=>{ reasons.push(reason);client.stop(); },
    fetchImpl: async()=>++calls===1 ? json(microsoftOperationChallenge(),428) : csrfFailure() });boundary.activate();
  client=createPlatformMicrosoftOperationsClient({ origin,fetchImpl: boundary.fetch,csrfTokenProvider: ()=>'C'.repeat(43),
    onResponseError: boundary.onResponseError,refreshSession: async()=>assert.fail('no refresh'),
    confirmation: async(_pending,{ readStatus,signal })=>readStatus({ signal }) });
  await assert.rejects(client.request('tenants',{ method: 'POST',body: {} }));
  assert.equal(calls,2);assert.deepEqual(reasons,['csrf']);
});
