import { expect,test } from '@playwright/test';
import { platformOperatorFixture } from '../support/platform-admin-contract-fixtures.js';
import { microsoftOperationChallenge } from '../support/platform-microsoft-operation-fixture.js';

const tenantId='10000000-0000-4000-8000-000000000004';
const targetPath=`/api/v1/platform/tenants/${tenantId}/recovery/user-session-revocation/targets`;
async function setup(page,{ mode='microsoft_mfa',code='PLATFORM_CSRF_INVALID' }={}) {
  const requests=[],operator=platformOperatorFixture('platform_security_admin');
  let sessionReads=0;
  await page.route('**/api/v1/platform/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    requests.push({ path,method: request.method(),csrf: request.headers()['x-csrf-token'] });
    let status=200,body;
    if (path==='/api/v1/platform/session') {
      sessionReads++;body={ operatorId: operator.id,roles: operator.roles,permissions: operator.permissions,
        assurance: { level: 'mfa',authenticatedAt: '2099-01-01T00:00:00.000Z' },
        expiresAt: '2099-01-01T04:00:00.000Z',stepUpExpiresAt: null,csrfToken: (sessionReads===1 ? 'C' : 'N').repeat(43) };
    } else if (path==='/api/v1/platform/auth/passkey/configuration' && mode==='application_passkey') {
      body={ mode,environment: 'int',minimumPasskeys: 1,requestId: operator.id };
    } else if (path==='/api/v1/platform/auth/microsoft/operation/configuration') {
      body={ mode,environment: 'int' };
    } else if (path==='/api/v1/platform/tenants') {
      body={ schemaVersion: 1,snapshotAt: '2026-12-02T12:00:00.000Z',items: [{ tenantId,displayName: 'Private recovery fixture',
        lifecycle: { status: 'active',revision: 1 },onboardingState: 'complete',identityState: 'active',
        invitation: { id: null,state: 'none',revision: null,expiresAt: null },updatedAt: '2026-12-02T12:00:00.000Z' }],nextCursor: null };
    } else if (path===targetPath) {
      status=sessionReads===1 ? 403 : 428;
      body=status===403 ? { error: { code } } : microsoftOperationChallenge(url.origin);
    } else { status=404;body={ error: { code: 'PLATFORM_NOT_FOUND' } }; }
    await route.fulfill({ status,contentType: 'application/json',body: JSON.stringify(body) });
  });
  await page.goto(`/platform-admin/#tenant=${tenantId}&section=recovery`);
  await expect(page.locator('[data-platform-admin-section="recovery"] article')).toHaveCount(8);
  return { requests,sessionReads: ()=>sessionReads };
}

for (const mode of ['microsoft_mfa','application_passkey']) test(`${mode} stale proof gets a focused DE/EN reload gate without action replay`,
async({ page })=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const f=await setup(page,{ mode });
  await page.locator('[data-platform-admin-recovery-targets-load="user-session-revocation"]').click();
  const entry=page.locator('[data-authentication-surface="platform"]');
  await expect(entry.getByRole('heading',{ name: 'Sitzungsstand geändert',exact: true })).toBeVisible();
  await expect(entry.locator('main')).toBeFocused();
  await expect(entry.getByRole('button',{ name: 'Anwendung neu laden',exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Private recovery fixture');
  await expect(page.locator('#platformAdminSecurityTitle')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-authentication-ready','true');
  const count=f.requests.length;
  await entry.getByRole('combobox').selectOption('en');
  await expect(entry.getByRole('heading',{ name: 'Session state changed',exact: true })).toBeVisible();
  await expect(entry).toContainText('No action will be retried automatically');
  expect(f.requests).toHaveLength(count);expect(f.sessionReads()).toBe(1);
  expect(f.requests.filter(item=>item.path===targetPath)).toHaveLength(1);
  expect(f.requests.every(item=>item.method==='GET')).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  if (mode==='microsoft_mfa') {
    const reload=entry.getByRole('button',{ name: 'Reload application',exact: true });await reload.focus();await reload.press('Enter');
    await expect(page.locator('[data-platform-admin-section="recovery"] article')).toHaveCount(8);
    expect(f.sessionReads()).toBe(2);expect(f.requests.filter(item=>item.path===targetPath)).toHaveLength(1);
    await page.locator('[data-platform-admin-recovery-targets-load="user-session-revocation"]').click();
    const dialog=page.locator('dialog[aria-labelledby="platformMicrosoftOperationTitle"]');
    await expect(dialog).toBeVisible();
    expect(f.requests.filter(item=>item.path===targetPath).map(item=>item.csrf)).toEqual(['C'.repeat(43),'N'.repeat(43)]);
    await dialog.getByRole('button',{ name: /^(Abbrechen|Cancel)$/ }).click();await expect(dialog).toBeHidden();
    expect(f.requests.filter(item=>item.path===targetPath)).toHaveLength(2);
    expect(f.requests.every(item=>item.method==='GET')).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('ordinary recovery403 retains the workspace and never offers session replacement',async({ page })=>{
  const f=await setup(page,{ code: 'PLATFORM_FORBIDDEN' });
  await page.locator('[data-platform-admin-recovery-targets-load="user-session-revocation"]').click();
  await expect(page.getByText('Die Recovery-Anfrage konnte nicht abgeschlossen werden.',{ exact: false })).toBeVisible();
  await expect(page.locator('[data-authentication-surface="platform"]')).toHaveCount(0);
  await expect(page.locator('#platformAdminSecurityTitle')).toBeVisible();
  expect(f.requests.filter(item=>item.path===targetPath)).toHaveLength(1);expect(f.sessionReads()).toBe(1);
});
