import assert from 'node:assert/strict';
import test from 'node:test';
import { PRODUCTION_AUTH_STATUS } from '../src/platform/production-session.js';

const previousDocumentAtImport = globalThis.document;
const previousLocalStorageAtImport = globalThis.localStorage;
globalThis.document = {
  documentElement: { lang: 'de' },
  querySelector(selector) {
    if (selector !== 'meta[name="conference-runtime"]') return null;
    return { getAttribute: () => 'production' };
  },
};
globalThis.localStorage = {
  getItem() { return null; },
  setItem() {},
  removeItem() {},
};
const {
  createApplicationContext,
  createApplicationContextFromState,
} = await import('../src/platform/application-context.js');
if (previousDocumentAtImport === undefined) delete globalThis.document;
else globalThis.document = previousDocumentAtImport;
if (previousLocalStorageAtImport === undefined) delete globalThis.localStorage;
else globalThis.localStorage = previousLocalStorageAtImport;

const MANAGER_PERMISSIONS = Object.freeze([
  'request:read',
  'request:cancel',
  'request:manage',
  'tenant:rooms:business:manage',
  'tenant:catalogue:manage',
]);
const TENANT_ADMIN_PERMISSIONS = Object.freeze([
  'request:read',
  'request:cancel',
  'tenant:configure',
  'tenant:users:manage',
  'tenant:integrations:manage',
  'tenant:audit:read',
]);
const DUAL_PERMISSIONS = Object.freeze([
  ...MANAGER_PERMISSIONS,
  'tenant:configure',
  'tenant:users:manage',
  'tenant:integrations:manage',
  'tenant:audit:read',
]);

function withProductionDocument(run) {
  const previousDocument = globalThis.document;
  globalThis.document = {
    documentElement: { lang: 'de' },
    querySelector(selector) {
      if (selector !== 'meta[name="conference-runtime"]') return null;
      return { getAttribute: () => 'production' };
    },
  };
  try {
    return run();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

function session({ roles, permissions }) {
  return Object.freeze({
    user: Object.freeze({ id: '11111111-1111-4111-8111-111111111111' }),
    tenant: Object.freeze({ id: '22222222-2222-4222-8222-222222222222', status: 'active' }),
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
    session: Object.freeze({ expiresAt: '2026-08-25T18:00:00.000Z' }),
  });
}

function startupCatalogPage(section) {
  return {
    schemaVersion: 2,
    configurationRevisions: {
      organization: 1, locations: 1, catalogue: 1, bookingPolicies: 1, costAllocation: 1,
    },
    bookingPolicy: {
      policyVersionId: 'policy-1',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      evaluatedAt: '2026-08-30T12:00:00.000Z',
      rules: {
        minimumLeadTimeMinutes: 0,
        maximumAdvanceMinutes: 527040,
        cancellationWindowMinutes: 0,
        changeWindowMinutes: 0,
        maximumParticipants: 500,
        allowedSiteIds: [],
        allowedRoomIds: [],
        allowedServiceIds: [],
      },
    },
    organization: { defaultCurrency: 'EUR' },
    costAllocation: { allocationRequired: false },
    context: 'startup_context',
    section,
    entries: [],
    page: { limit: 10, complete: true, nextCursor: null },
  };
}

function productionContext(productionSession, status = PRODUCTION_AUTH_STATUS.AUTHENTICATED) {
  return withProductionDocument(() => createApplicationContextFromState({
    productionSession,
    productionAuthenticationStatus: status,
  }));
}

test('production capability checks preserve independent Employee, Conference Manager and Tenant Admin roles', () => {
  const employee = productionContext(session({
    roles: ['employee'],
    permissions: ['request:read', 'request:cancel'],
  }));
  assert.equal(employee.isAuthenticated(), true);
  assert.equal(employee.sessionExpiresAt(), '2026-08-25T18:00:00.000Z');
  assert.equal(employee.isManager(), false);
  assert.equal(employee.canManageRoomBusiness(), false);
  assert.equal(employee.canManageTenantCatalogue(), false);
  assert.equal(employee.canManageTenantUsers(), false);

  const manager = productionContext(session({
    roles: ['employee', 'conference_manager'],
    permissions: MANAGER_PERMISSIONS,
  }));
  assert.equal(manager.isManager(), true);
  assert.equal(manager.canManageRoomBusiness(), true);
  assert.equal(manager.canManageTenantCatalogue(), true);
  assert.equal(manager.canManageTenantUsers(), false);
  assert.equal(manager.hasTenantAdminPermission('tenant:configure'), false);

  const tenantAdmin = productionContext(session({
    roles: ['employee', 'tenant_admin'],
    permissions: TENANT_ADMIN_PERMISSIONS,
  }));
  assert.equal(tenantAdmin.isManager(), false);
  assert.equal(tenantAdmin.canManageRoomBusiness(), false);
  assert.equal(tenantAdmin.canManageTenantCatalogue(), false);
  assert.equal(tenantAdmin.canManageTenantUsers(), true);
  assert.equal(tenantAdmin.hasTenantAdminPermission('tenant:configure'), true);

  const combined = productionContext(session({
    roles: ['employee', 'conference_manager', 'tenant_admin'],
    permissions: DUAL_PERMISSIONS,
  }));
  assert.equal(combined.isManager(), true);
  assert.equal(combined.canManageRoomBusiness(), true);
  assert.equal(combined.canManageTenantCatalogue(), true);
  assert.equal(combined.canManageTenantUsers(), true);
  assert.equal(combined.hasTenantAdminPermission('tenant:configure'), true);
});

test('production context requires authenticated session status before exposing any privileged presentation capability', () => {
  const elevated = session({
    roles: ['employee', 'conference_manager', 'tenant_admin'],
    permissions: DUAL_PERMISSIONS,
  });

  for (const status of [PRODUCTION_AUTH_STATUS.UNAUTHENTICATED, PRODUCTION_AUTH_STATUS.UNAVAILABLE, 'browser-forged']) {
    const context = productionContext(elevated, status);
    assert.equal(context.isAuthenticated(), false);
    assert.equal(context.isManager(), false);
    assert.equal(context.canManageRoomBusiness(), false);
    assert.equal(context.canManageTenantCatalogue(), false);
    assert.equal(context.canManageTenantUsers(), false);
    assert.equal(context.role(), 'employee');
    assert.equal(context.authenticationRuntime(), null);
  }
});

test('production context never reads browser demo role state to establish authority', () => {
  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = new Proxy({}, {
    get() {
      throw new Error('PRODUCTION_LOCAL_STORAGE_ACCESSED');
    },
  });
  try {
    const context = productionContext(null, PRODUCTION_AUTH_STATUS.UNAUTHENTICATED);
    assert.equal(context.isAuthenticated(), false);
    assert.equal(context.isManager(), false);
    assert.equal(context.canManageRoomBusiness(), false);
    assert.equal(context.canManageTenantCatalogue(), false);
    assert.equal(context.canManageTenantUsers(), false);
    assert.equal(context.canSwitchRole(), false);
    assert.equal(context.setRole('manager'), false);
  } finally {
    if (previousLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousLocalStorage;
  }
});

test('Customer Demo context derives identity and capabilities only from the validated server session', async () => {
  const calls = [];
  const demoSession = Object.freeze({
    ...session({
      roles: ['employee', 'conference_manager'],
      permissions: MANAGER_PERMISSIONS,
    }),
    demo: Object.freeze({ persona: 'conference_manager' }),
  });
  const runtime = Object.freeze({
    apiClient: Object.freeze({ async request() { throw new Error('NOT_EXPECTED'); } }),
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
    async selectContext(value) { calls.push(value); },
  });
  const tenants = Object.freeze([
    Object.freeze({ id: demoSession.tenant.id, displayName: 'Northwind' }),
    Object.freeze({ id: '33333333-3333-4333-8333-333333333333', displayName: 'Contoso' }),
  ]);
  const context = createApplicationContextFromState({
    runtimeMode: 'demo',
    productionSession: demoSession,
    productionAuthenticationStatus: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
    authenticationRuntime: runtime,
    demoTenants: tenants,
    serverProfile: { displayName: 'Demo Manager' },
  });

  assert.equal(context.isDemoRuntime(), true);
  assert.equal(context.isAuthenticated(), true);
  assert.equal(context.isManager(), true);
  assert.equal(context.canManageRoomBusiness(), true);
  assert.equal(context.canManageTenantCatalogue(), true);
  assert.equal(context.canManageTenantUsers(), false);
  assert.equal(context.userId(), demoSession.user.id);
  assert.equal(context.tenantId(), demoSession.tenant.id);
  assert.equal(context.demoPersona(), 'conference_manager');
  assert.equal(context.fullName(), 'Demo Manager');
  assert.equal(context.serverPersistence(), context.productionPersistence());
  assert.deepEqual(context.demoTenants(), tenants);
  await context.switchDemoContext({ tenantId: tenants[1].id, persona: 'dual_role' });
  await context.setRole('manager');
  assert.deepEqual(calls, [
    { tenantId: tenants[1].id, persona: 'dual_role' },
    { tenantId: demoSession.tenant.id, persona: 'conference_manager' },
  ]);
});

test('authenticated context refreshes its Request projection from server persistence', async () => {
  const runtime = Object.freeze({
    apiClient: Object.freeze({
      async request(path) {
        assert.match(path, /^v1\/application\/requests\?/);
        assert.equal(new URL(path, 'https://example.test').searchParams.get('scope'), 'own');
        return {
          schemaVersion: 2,
          asOf: '2026-08-30T12:00:00.000Z',
          requests: [],
          page: { limit: 10, complete: true, nextCursor: null },
        };
      },
    }),
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
  });
  const context = createApplicationContextFromState({
    runtimeMode: 'production',
    productionSession: session({
      roles: ['employee'],
      permissions: ['request:read', 'request:cancel'],
    }),
    productionAuthenticationStatus: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
    authenticationRuntime: runtime,
    serverRequests: [{ id: 'stale-request' }],
  });

  assert.deepEqual(context.requests(), [{ id: 'stale-request' }]);
  assert.deepEqual(await context.refreshRequests(), []);
  assert.deepEqual(context.requests(), []);
});

test('authenticated context refreshes its notification projection from server persistence', async () => {
  const runtime = Object.freeze({
    apiClient: Object.freeze({
      async request(path, options) {
        assert.equal(path, 'v1/application/notifications');
        assert.equal(options.signal instanceof AbortSignal, true);
        return {
          schemaVersion: 1,
          notifications: [{ id: 'notification-2', title: 'Request changed' }],
        };
      },
    }),
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
  });
  const context = createApplicationContextFromState({
    runtimeMode: 'production',
    productionSession: session({
      roles: ['employee'],
      permissions: ['request:read', 'request:cancel'],
    }),
    productionAuthenticationStatus: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
    authenticationRuntime: runtime,
    serverNotifications: [{ id: 'notification-1', title: 'Stale' }],
    optionalProjectionTimeoutMs: 50,
  });

  assert.deepEqual(context.notifications(), [{ id: 'notification-1', title: 'Stale' }]);
  assert.deepEqual(await context.refreshNotifications(), [
    { id: 'notification-2', title: 'Request changed' },
  ]);
  assert.deepEqual(context.notifications(), [{ id: 'notification-2', title: 'Request changed' }]);
});

test('runtime authority invalidation clears every cached projection, capability and pending refresh', async () => {
  let releaseNotifications;
  const notificationGate = new Promise((resolve) => { releaseNotifications = resolve; });
  const runtime = Object.freeze({
    apiClient: Object.freeze({
      async request(path) {
        assert.equal(path, 'v1/application/notifications');
        await notificationGate;
        return {
          schemaVersion: 1,
          notifications: [{ id: 'notification-new', title: 'Must not be restored' }],
        };
      },
    }),
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
  });
  const context = createApplicationContextFromState({
    runtimeMode: 'production',
    productionSession: session({
      roles: ['employee', 'conference_manager'],
      permissions: MANAGER_PERMISSIONS,
    }),
    productionAuthenticationStatus: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
    authenticationRuntime: runtime,
    serverProfile: { displayName: 'Demo Manager' },
    serverCatalog: { rooms: [{ id: 'room-a' }] },
    serverRequests: [{ id: 'request-a' }],
    serverNotifications: [{ id: 'notification-old', title: 'Cached' }],
  });
  const pendingNotifications = context.refreshNotifications();

  assert.equal(context.invalidateAuthority(Object.assign(new Error('temporary'), { code: 'HTTP_503' })), false);
  assert.equal(context.isAuthenticated(), true);
  assert.equal(context.invalidateAuthority(Object.assign(new Error('forbidden'), { code: 'HTTP_403' })), true);
  releaseNotifications();
  await pendingNotifications;

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAUTHENTICATED);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(context.isManager(), false);
  assert.equal(context.canManageRoomBusiness(), false);
  assert.equal(context.canManageTenantCatalogue(), false);
  assert.equal(context.fullName(), '');
  assert.deepEqual(context.profile, { displayName: '', firstName: '', lastName: '' });
  assert.deepEqual(context.getCatalog(), {
    sites: [], rooms: [], services: [], cateringPackages: [], cateringItems: [], costCenters: [],
  });
  assert.deepEqual(context.requests(), []);
  assert.deepEqual(context.notifications(), []);
  assert.equal(context.userId(), '');
  assert.equal(context.tenantId(), '');
  assert.equal(context.serverPersistence(), null);
  assert.equal(context.productionPersistence(), null);
});

test('optional startup 401/403 invalidates authentication while harmless optional failures degrade', async () => {
  for (const code of ['HTTP_401', 'HTTP_403']) {
    const authenticatedSession = session({
      roles: ['employee'],
      permissions: ['request:read', 'request:cancel'],
    });
    const context = await createApplicationContext({
      runtimeMode: 'production',
      async authenticationBootstrap() {
        return {
          status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
          session: authenticatedSession,
          runtime: Object.freeze({
            apiClient: Object.freeze({
              async request(path) {
                if (path === 'v1/application/profile') {
                  return { schemaVersion: 1, profile: { displayName: 'Must be cleared' } };
                }
                if (path.startsWith('v1/application/catalog?')) {
                  return startupCatalogPage(new URLSearchParams(path.split('?')[1]).get('section'));
                }
                if (path.startsWith('v1/application/requests?')) {
                  return {
                    schemaVersion: 2,
                    asOf: '2026-08-30T12:00:00.000Z',
                    requests: [],
                    page: { limit: 10, complete: true, nextCursor: null },
                  };
                }
                if (path === 'v1/application/notifications') {
                  throw Object.assign(new Error(code), { code });
                }
                throw new Error('UNEXPECTED_STARTUP_PATH');
              },
            }),
          }),
        };
      },
    });

    assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAUTHENTICATED, code);
    assert.equal(context.isAuthenticated(), false, code);
    assert.equal(context.isManager(), false, code);
    assert.equal(context.fullName(), '', code);
    assert.deepEqual(context.notifications(), [], code);
  }
});

test('Customer Demo startup authority failure clears context-switch recovery and Tenant inventory', async () => {
  const authenticatedSession = Object.freeze({
    ...session({
      roles: ['employee'],
      permissions: ['request:read', 'request:cancel'],
    }),
    demo: Object.freeze({ persona: 'employee' }),
  });
  const tenants = Object.freeze([
    Object.freeze({ id: authenticatedSession.tenant.id, displayName: 'Northwind' }),
  ]);
  const context = await createApplicationContext({
    runtimeMode: 'demo',
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: authenticatedSession,
        tenants,
        runtime: Object.freeze({
          status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
          async selectContext() { throw new Error('CONTEXT_SWITCH_MUST_NOT_RUN'); },
          apiClient: Object.freeze({
            async request(path) {
              if (path === 'v1/application/profile') {
                return { schemaVersion: 1, profile: { displayName: 'Must be cleared' } };
              }
              if (path.startsWith('v1/application/catalog?')) {
                return startupCatalogPage(new URLSearchParams(path.split('?')[1]).get('section'));
              }
              if (path.startsWith('v1/application/requests?')) {
                throw Object.assign(new Error('unauthenticated'), { code: 'HTTP_401' });
              }
              if (path === 'v1/application/notifications') {
                return { schemaVersion: 1, notifications: [] };
              }
              throw new Error('UNEXPECTED_STARTUP_PATH');
            },
          }),
        }),
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAUTHENTICATED);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(context.canSwitchRole(), false);
  assert.equal(context.tenantId(), '');
  assert.equal(context.demoPersona(), null);
  assert.deepEqual(context.demoTenants(), []);
  assert.equal(await context.switchDemoContext({ tenantId: tenants[0].id, persona: 'employee' }), false);
});

for (const serverCode of ['FORBIDDEN', null]) {
  test(`ready Demo Tenant denies context recovery on unclassified or revoked authority: ${serverCode}`, async () => {
    const readySession = Object.freeze({
      ...session({ roles: ['employee'], permissions: ['request:read', 'request:cancel'] }),
      tenant: Object.freeze({ id: '33333333-3333-4333-8333-333333333333', status: 'ready' }),
      demo: Object.freeze({ persona: 'employee' }),
    });
    const context = await createApplicationContext({
      runtimeMode: 'demo',
      async authenticationBootstrap() {
        return {
          status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
          session: readySession,
          tenants: [{ id: readySession.tenant.id, displayName: 'Contoso' }],
          runtime: Object.freeze({
            status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
            async selectContext() { throw new Error('CONTEXT_SWITCH_MUST_NOT_RUN'); },
            apiClient: Object.freeze({
              async request(path) {
                if (path.startsWith('v1/application/requests?')) {
                  throw Object.assign(new Error('denied'), {
                    code: 'HTTP_403',
                    ...(serverCode === null ? {} : { serverCode }),
                  });
                }
                if (path === 'v1/application/profile') {
                  return { schemaVersion: 1, profile: { displayName: 'Must be cleared' } };
                }
                if (path === 'v1/application/notifications') {
                  return { schemaVersion: 1, notifications: [] };
                }
                return startupCatalogPage(new URLSearchParams(path.split('?')[1]).get('section'));
              },
            }),
          }),
        };
      },
    });
    assert.equal(context.isAuthenticated(), false);
    assert.equal(context.canSwitchRole(), false);
    assert.deepEqual(context.demoTenants(), []);
  });
}

test('stalled optional startup projections are aborted without blocking authenticated rendering', async () => {
  const authenticatedSession = session({
    roles: ['employee'],
    permissions: ['request:read', 'request:cancel'],
  });
  let aborted = 0;
  const context = await createApplicationContext({
    runtimeMode: 'production',
    optionalProjectionTimeoutMs: 5,
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: authenticatedSession,
        runtime: Object.freeze({
          apiClient: Object.freeze({
            async request(path, options = {}) {
              if (path === 'v1/application/profile') {
                return { schemaVersion: 1, profile: { displayName: 'Demo Employee' } };
              }
              if (path.startsWith('v1/application/catalog?')) {
                const section = new URL(`https://example.test/${path}`).searchParams.get('section');
                return startupCatalogPage(section);
              }
              if (path.startsWith('v1/application/requests?')) {
                return {
                  schemaVersion: 2,
                  asOf: '2026-08-30T12:00:00.000Z',
                  requests: [],
                  page: { limit: 10, complete: true, nextCursor: null },
                };
              }
              if (path === 'v1/application/notifications') {
                return new Promise((resolve, reject) => {
                  options.signal.addEventListener('abort', () => {
                    aborted += 1;
                    reject(new Error('OPTIONAL_PROJECTION_ABORTED'));
                  }, { once: true });
                });
              }
              throw new Error('UNEXPECTED_STARTUP_PATH');
            },
          }),
        }),
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.AUTHENTICATED);
  assert.equal(context.isAuthenticated(), true);
  assert.equal(aborted, 1);
  assert.deepEqual(context.notifications(), []);
});

test('required startup projection failure invalidates the effective authenticated context', async () => {
  const authenticatedSession = session({
    roles: ['employee', 'conference_manager'],
    permissions: MANAGER_PERMISSIONS,
  });
  const context = await createApplicationContext({
    runtimeMode: 'production',
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: authenticatedSession,
        runtime: Object.freeze({
          apiClient: Object.freeze({
            async request() { throw new Error('REQUIRED_PROJECTION_UNAVAILABLE'); },
          }),
        }),
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAVAILABLE);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(context.isManager(), false);
  assert.deepEqual(context.requests(), []);
});

test('Customer Demo keeps its validated context switch available after a required projection outage', async () => {
  const calls = [];
  const authenticatedSession = Object.freeze({
    ...session({
      roles: ['employee'],
      permissions: ['request:read', 'request:cancel'],
    }),
    tenant: Object.freeze({
      id: '33333333-3333-4333-8333-333333333333',
      status: 'ready',
    }),
    demo: Object.freeze({ persona: 'employee' }),
  });
  const tenants = Object.freeze([
    Object.freeze({ id: '22222222-2222-4222-8222-222222222222', displayName: 'Northwind' }),
    Object.freeze({ id: authenticatedSession.tenant.id, displayName: 'Contoso' }),
  ]);
  const runtime = Object.freeze({
    apiClient: Object.freeze({
      async request(path) {
        if (path.startsWith('v1/application/requests?')) {
          throw Object.assign(new Error('HTTP_503'), { code: 'HTTP_503' });
        }
        if (path === 'v1/application/profile') {
          return { schemaVersion: 1, profile: { displayName: 'Demo Employee' } };
        }
        if (path === 'v1/application/notifications') {
          return { schemaVersion: 1, notifications: [] };
        }
        return startupCatalogPage(new URLSearchParams(path.split('?')[1]).get('section'));
      },
    }),
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
    async selectContext(value) { calls.push(value); },
  });
  const context = await createApplicationContext({
    runtimeMode: 'demo',
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: authenticatedSession,
        tenants,
        runtime,
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAVAILABLE);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(context.isManager(), false);
  assert.equal(context.canSwitchRole(), true);
  assert.equal(context.tenantId(), authenticatedSession.tenant.id);
  assert.equal(context.demoPersona(), 'employee');
  assert.deepEqual(context.demoTenants(), tenants);
  await context.switchDemoContext({ tenantId: tenants[0].id, persona: 'employee' });
  assert.deepEqual(calls, [{ tenantId: tenants[0].id, persona: 'employee' }]);
});

test('ready Demo Tenant denial retains only the validated context-switch snapshot', async () => {
  const calls = [];
  const readySession = Object.freeze({
    ...session({ roles: ['employee'], permissions: ['request:read', 'request:cancel'] }),
    tenant: Object.freeze({
      id: '33333333-3333-4333-8333-333333333333',
      status: 'ready',
    }),
    demo: Object.freeze({ persona: 'employee' }),
  });
  const tenants = Object.freeze([
    Object.freeze({ id: '22222222-2222-4222-8222-222222222222', displayName: 'Northwind' }),
    Object.freeze({ id: readySession.tenant.id, displayName: 'Contoso' }),
  ]);
  const runtime = Object.freeze({
    status() { return PRODUCTION_AUTH_STATUS.AUTHENTICATED; },
    async selectContext(value) { calls.push(value); },
    apiClient: Object.freeze({
      async request(path) {
        if (path.startsWith('v1/application/requests?')) {
          throw Object.assign(new Error('tenant unavailable'), {
            code: 'HTTP_403',
            serverCode: 'TENANT_UNAVAILABLE',
          });
        }
        if (path === 'v1/application/profile') {
          return { schemaVersion: 1, profile: { displayName: 'Must not be exposed' } };
        }
        if (path === 'v1/application/notifications') {
          return { schemaVersion: 1, notifications: [] };
        }
        return startupCatalogPage(new URLSearchParams(path.split('?')[1]).get('section'));
      },
    }),
  });
  const context = await createApplicationContext({
    runtimeMode: 'demo',
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: readySession,
        tenants,
        runtime,
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAUTHENTICATED);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(context.isManager(), false);
  assert.equal(context.fullName(), '');
  assert.deepEqual(context.requests(), []);
  assert.deepEqual(context.notifications(), []);
  assert.equal(context.serverPersistence(), null);
  assert.equal(context.canSwitchRole(), true);
  assert.equal(context.tenantId(), readySession.tenant.id);
  assert.equal(context.demoPersona(), 'employee');
  assert.deepEqual(context.demoTenants(), tenants);
  await context.switchDemoContext({ tenantId: tenants[0].id, persona: 'employee' });
  assert.deepEqual(calls, [{ tenantId: tenants[0].id, persona: 'employee' }]);
});

test('stalled required startup projections are aborted and fail closed', async () => {
  const authenticatedSession = session({
    roles: ['employee'],
    permissions: ['request:read', 'request:cancel'],
  });
  const abortedPaths = [];
  const context = await createApplicationContext({
    runtimeMode: 'production',
    requiredProjectionTimeoutMs: 5,
    async authenticationBootstrap() {
      return {
        status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,
        session: authenticatedSession,
        runtime: Object.freeze({
          apiClient: Object.freeze({
            async request(path, options = {}) {
              if (path === 'v1/application/notifications') {
                return { schemaVersion: 1, notifications: [] };
              }
              assert.equal(options.signal instanceof AbortSignal, true);
              return new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                  abortedPaths.push(path);
                  reject(new Error('REQUIRED_PROJECTION_ABORTED'));
                }, { once: true });
              });
            },
          }),
        }),
      };
    },
  });

  assert.equal(context.authenticationStatus(), PRODUCTION_AUTH_STATUS.UNAVAILABLE);
  assert.equal(context.isAuthenticated(), false);
  assert.equal(abortedPaths.length, 3);
  assert.equal(abortedPaths.includes('v1/application/profile'), true);
});


test('ready Production Tenant Admin retains administrative session without active-only business projections',async()=>{
  const admin=session({ roles: ['employee','tenant_admin'],permissions: TENANT_ADMIN_PERMISSIONS });
  const ready=Object.freeze({ ...admin,tenant: Object.freeze({ ...admin.tenant,status: 'ready' }) });
  const context=await createApplicationContext({ runtimeMode: 'production',authenticationBootstrap: async()=>({
    status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,session: ready,runtime: { apiClient: {
      request() { assert.fail('ready setup cannot infer or fetch active-only business authority'); } } } }) });
  assert.equal(context.isAuthenticated(),true);assert.equal(context.isTenantAdmin(),true);assert.equal(context.isManager(),false);
  assert.equal(context.tenantStatus(),'ready');assert.deepEqual(context.requests(),[]);assert.equal(context.canSwitchRole(),false);
  assert.equal(context.invalidateAuthority(Object.assign(new Error('denied'),{ code: 'HTTP_403' })),true);
  assert.equal(context.isAuthenticated(),false);assert.equal(context.isTenantAdmin(),false);
});

for (const identity of [
  { roles: ['employee'],permissions: ['request:read','request:cancel'] },
  { roles: ['employee','conference_manager'],permissions: MANAGER_PERMISSIONS },
  { roles: ['employee','tenant_admin'],permissions: ['tenant:integrations:manage'] },
]) {
  test(`ready Production ${identity.roles.at(-1)} without setup can only sign out`,async()=>{
    const active=session(identity);
    const ready=Object.freeze({ ...active,tenant: Object.freeze({ ...active.tenant,status: 'ready' }) });
    let reads=0;
    const context=await createApplicationContext({ runtimeMode: 'production',authenticationBootstrap: async()=>({
      status: PRODUCTION_AUTH_STATUS.AUTHENTICATED,session: ready,runtime: { apiClient: {
        async request() { reads++;throw Object.assign(new Error('denied'),{ code: 'HTTP_403' }); } } } }) });
    assert.equal(context.isAuthenticated(),true);assert.equal(context.isAwaitingActivation(),true);
    assert.equal(context.serverPersistence(),null);assert.equal(context.isManager(),false);
    assert.equal(context.isTenantAdmin(),false);assert.equal(context.canSwitchRole(),false);
    assert.equal(context.canManageRoomBusiness(),false);assert.equal(context.canManageTenantCatalogue(),false);
    await Promise.all([context.refreshRequests(),context.refreshNotifications(),context.reloadReferenceData()]);
    assert.equal(reads,0);
    context.invalidateAuthority(Object.assign(new Error('expired'),{ code: 'HTTP_401' }));
    assert.equal(context.isAuthenticated(),false);assert.equal(context.isAwaitingActivation(),false);
  });
}
