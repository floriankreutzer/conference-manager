import { language } from '../core/i18n.js';
import {
  RUNTIME_MODE,
  USER_ROLE,
  runtimeModeFromDocument,
} from '../core/security-policy.js';
import { createProductionPersistence } from './production-persistence.js';
import {
  PRODUCTION_AUTH_STATUS,
  PRODUCTION_TENANT_STATUS,
  PRODUCTION_PERMISSION,
  PRODUCTION_TENANT_ROLE,
} from './production-session.js';
import { authorityFailureCode } from '../shared/authority-failure.js';

const EMPTY_PROFILE = Object.freeze({ displayName: '', firstName: '', lastName: '' });
const EMPTY_CATALOG = Object.freeze({
  sites: Object.freeze([]),
  rooms: Object.freeze([]),
  services: Object.freeze([]),
  cateringPackages: Object.freeze([]),
  cateringItems: Object.freeze([]),
  costCenters: Object.freeze([]),
});
const EMPTY_REQUESTS = Object.freeze([]);
const EMPTY_NOTIFICATIONS = Object.freeze([]);
const REQUIRED_PROJECTION_TIMEOUT_MS = 10_000;
const OPTIONAL_PROJECTION_TIMEOUT_MS = 5_000;
const PRODUCTION_AUTH_STATUSES = new Set(Object.values(PRODUCTION_AUTH_STATUS));
const CONFERENCE_MANAGER_PERMISSIONS = new Set([
  PRODUCTION_PERMISSION.REQUEST_MANAGE,
  PRODUCTION_PERMISSION.TENANT_ROOMS_BUSINESS_MANAGE,
  PRODUCTION_PERMISSION.TENANT_CATALOGUE_MANAGE,
]);
const TENANT_ADMIN_PERMISSIONS = new Set([
  PRODUCTION_PERMISSION.TENANT_CONFIGURE,
  PRODUCTION_PERMISSION.TENANT_USERS_MANAGE,
  PRODUCTION_PERMISSION.TENANT_INTEGRATIONS_MANAGE,
  PRODUCTION_PERMISSION.TENANT_AUDIT_READ,
]);

function normalizedAuthenticationStatus(value) {
  return PRODUCTION_AUTH_STATUSES.has(value) ? value : PRODUCTION_AUTH_STATUS.UNAVAILABLE;
}

function normalizedProfile(value) {
  const displayName = typeof value?.displayName === 'string' ? value.displayName.trim() : '';
  if (!displayName) return EMPTY_PROFILE;
  const [firstName = '', ...rest] = displayName.split(/\s+/);
  return Object.freeze({ displayName, firstName, lastName: rest.join(' ') });
}

function immutableArray(value, fallback) {
  return Array.isArray(value) ? Object.freeze([...value]) : fallback;
}

function localizedValue(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const selected = language();
  return String(value[selected] || value.de || value.en || '');
}

function normalizedOptionalProjectionTimeout(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 30_000
    ? value
    : OPTIONAL_PROJECTION_TIMEOUT_MS;
}

async function loadBoundedProjection(load, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await load(controller.signal);
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

function readyWithoutSetup(runtimeMode, session) {
  return runtimeMode === RUNTIME_MODE.PRODUCTION && session?.tenant?.status === PRODUCTION_TENANT_STATUS.READY
    && !(session.roles?.includes(PRODUCTION_TENANT_ROLE.TENANT_ADMIN)
      && session.permissions?.includes(PRODUCTION_PERMISSION.TENANT_INTEGRATIONS_MANAGE)
      && session.permissions?.includes(PRODUCTION_PERMISSION.TENANT_USERS_MANAGE));
}

export function createApplicationContextFromState({
  runtimeMode = runtimeModeFromDocument(document),
  productionSession = null,
  productionAuthenticationStatus = PRODUCTION_AUTH_STATUS.UNAUTHENTICATED,
  authenticationRuntime = null,
  demoControlSession = null,
  demoTenants = EMPTY_REQUESTS,
  serverProfile = EMPTY_PROFILE,
  serverCatalog = EMPTY_CATALOG,
  serverRequests = EMPTY_REQUESTS,
  serverNotifications = EMPTY_NOTIFICATIONS,
  requiredProjectionTimeoutMs = REQUIRED_PROJECTION_TIMEOUT_MS,
  optionalProjectionTimeoutMs = OPTIONAL_PROJECTION_TIMEOUT_MS,
} = {}) {
  const isDemo = runtimeMode === RUNTIME_MODE.DEMO;
  let authenticationStatus = normalizedAuthenticationStatus(productionAuthenticationStatus);
  let trustedSession = authenticationStatus === PRODUCTION_AUTH_STATUS.AUTHENTICATED
    ? productionSession
    : null;
  // The validated session still owns logout and inactivity locking. It has no application authority.
  const restricted = readyWithoutSetup(runtimeMode, trustedSession);
  let recoverableDemoSession = isDemo
    && authenticationRuntime?.status?.() === PRODUCTION_AUTH_STATUS.AUTHENTICATED
    ? (trustedSession || demoControlSession)
    : null;
  const roles = new Set(Array.isArray(trustedSession?.roles) ? trustedSession.roles : []);
  const permissions = new Set(Array.isArray(trustedSession?.permissions) ? trustedSession.permissions : []);
  const serverPersistence = trustedSession && !restricted && authenticationRuntime?.apiClient?.request
    ? createProductionPersistence({ apiClient: authenticationRuntime.apiClient })
    : null;
  let profile = normalizedProfile(serverProfile);
  let catalog = serverCatalog && typeof serverCatalog === 'object' ? serverCatalog : EMPTY_CATALOG;
  let catalogRefreshRevision = 0;
  let requests = immutableArray(serverRequests, EMPTY_REQUESTS);
  let requestRefreshRevision = 0;
  let notifications = immutableArray(serverNotifications, EMPTY_NOTIFICATIONS);
  let notificationRefreshRevision = 0;
  const requiredTimeout = normalizedOptionalProjectionTimeout(requiredProjectionTimeoutMs);
  const optionalTimeout = normalizedOptionalProjectionTimeout(optionalProjectionTimeoutMs);
  let tenants = immutableArray(demoTenants, EMPTY_REQUESTS);

  function hasCapability(role, permission) {
    return Boolean(trustedSession) && !restricted && roles.has(role) && permissions.has(permission);
  }

  function hasConferenceManagerPermission(permission) {
    return CONFERENCE_MANAGER_PERMISSIONS.has(permission)
      && hasCapability(PRODUCTION_TENANT_ROLE.CONFERENCE_MANAGER, permission);
  }

  function presentationRole() {
    if (hasCapability(PRODUCTION_TENANT_ROLE.TENANT_ADMIN, PRODUCTION_PERMISSION.TENANT_USERS_MANAGE)) {
      return USER_ROLE.TENANT_ADMIN;
    }
    if (hasConferenceManagerPermission(PRODUCTION_PERMISSION.REQUEST_MANAGE)) {
      return USER_ROLE.MANAGER;
    }
    return USER_ROLE.EMPLOYEE;
  }

  function canSwitchDemoContext() {
    return isDemo
      && Boolean(recoverableDemoSession)
      && typeof authenticationRuntime?.selectContext === 'function'
      && authenticationRuntime?.status?.() === PRODUCTION_AUTH_STATUS.AUTHENTICATED;
  }

  async function switchDemoContext({ tenantId, persona } = {}) {
    if (!canSwitchDemoContext()) return false;
    await authenticationRuntime.selectContext({ tenantId, persona });
    return true;
  }

  function invalidateAuthority(error) {
    if (!authorityFailureCode(error)) return false;
    authenticationStatus = PRODUCTION_AUTH_STATUS.UNAUTHENTICATED;
    trustedSession = null;
    recoverableDemoSession = null;
    tenants = EMPTY_REQUESTS;
    roles.clear();
    permissions.clear();
    profile = EMPTY_PROFILE;
    catalog = EMPTY_CATALOG;
    requests = EMPTY_REQUESTS;
    notifications = EMPTY_NOTIFICATIONS;
    catalogRefreshRevision += 1;
    requestRefreshRevision += 1;
    notificationRefreshRevision += 1;
    return true;
  }

  return Object.freeze({
    get profile() {
      return profile;
    },
    runtimeMode() {
      return runtimeMode;
    },
    isDemoRuntime() {
      return isDemo;
    },
    authenticationStatus() {
      return authenticationStatus;
    },
    authenticationRuntime() {
      return authenticationRuntime;
    },
    productionPersistence() {
      return trustedSession ? serverPersistence : null;
    },
    serverPersistence() {
      return trustedSession ? serverPersistence : null;
    },
    isAuthenticated() {
      return Boolean(trustedSession);
    },
    isAwaitingActivation() {
      return Boolean(trustedSession) && restricted;
    },
    canSwitchRole() {
      return canSwitchDemoContext();
    },
    userId() {
      return trustedSession?.user?.id || '';
    },
    sessionExpiresAt() {
      return trustedSession?.session?.expiresAt || '';
    },
    tenantId() {
      return trustedSession?.tenant?.id || recoverableDemoSession?.tenant?.id || '';
    },
    tenantStatus() {
      return trustedSession?.tenant?.status || recoverableDemoSession?.tenant?.status || null;
    },
    demoPersona() {
      if (!isDemo) return null;
      return trustedSession?.demo?.persona || recoverableDemoSession?.demo?.persona || null;
    },
    demoTenants() {
      return tenants;
    },
    switchDemoContext,
    setRole(value) {
      if (!isDemo || !recoverableDemoSession) return false;
      const persona = value === USER_ROLE.MANAGER ? 'conference_manager' : value;
      return switchDemoContext({ tenantId: recoverableDemoSession.tenant.id, persona });
    },
    getCatalog() {
      return catalog;
    },
    async reloadReferenceData() {
      if (!trustedSession || !serverPersistence) return catalog;
      const revision = catalogRefreshRevision + 1;
      catalogRefreshRevision = revision;
      const refreshed = await loadBoundedProjection(
        (signal) => serverPersistence.loadCatalog({ signal }),
        requiredTimeout,
      );
      if (trustedSession && revision === catalogRefreshRevision) catalog = refreshed;
      return catalog;
    },
    localized(value) {
      return localizedValue(value);
    },
    requests() {
      return requests;
    },
    async refreshRequests() {
      if (!trustedSession || !serverPersistence) return requests;
      const revision = requestRefreshRevision + 1;
      requestRefreshRevision = revision;
      const refreshed = immutableArray(await loadBoundedProjection(
        (signal) => serverPersistence.listOwnRequests({ signal }),
        requiredTimeout,
      ), EMPTY_REQUESTS);
      if (trustedSession && revision === requestRefreshRevision) requests = refreshed;
      return requests;
    },
    async refreshNotifications() {
      if (!trustedSession || !serverPersistence) return notifications;
      const revision = notificationRefreshRevision + 1;
      notificationRefreshRevision = revision;
      const refreshed = immutableArray(await loadBoundedProjection(
        (signal) => serverPersistence.listNotifications({ signal }),
        optionalTimeout,
      ), EMPTY_NOTIFICATIONS);
      if (trustedSession && revision === notificationRefreshRevision) notifications = refreshed;
      return notifications;
    },
    notifications(limit = 4) {
      return notifications.slice(0, Math.max(0, Number(limit) || 0));
    },
    role() {
      return presentationRole();
    },
    isManager() {
      return hasConferenceManagerPermission(PRODUCTION_PERMISSION.REQUEST_MANAGE);
    },
    hasConferenceManagerPermission,
    canManageRoomBusiness() {
      return hasConferenceManagerPermission(PRODUCTION_PERMISSION.TENANT_ROOMS_BUSINESS_MANAGE);
    },
    canManageTenantCatalogue() {
      return hasConferenceManagerPermission(PRODUCTION_PERMISSION.TENANT_CATALOGUE_MANAGE);
    },
    hasTenantAdminPermission(permission) {
      return TENANT_ADMIN_PERMISSIONS.has(permission)
        && hasCapability(PRODUCTION_TENANT_ROLE.TENANT_ADMIN, permission);
    },
    canManageTenantUsers() {
      return hasCapability(
        PRODUCTION_TENANT_ROLE.TENANT_ADMIN,
        PRODUCTION_PERMISSION.TENANT_USERS_MANAGE,
      );
    },
    isTenantAdmin() {
      return hasCapability(
        PRODUCTION_TENANT_ROLE.TENANT_ADMIN,
        PRODUCTION_PERMISSION.TENANT_USERS_MANAGE,
      );
    },
    fullName() {
      return profile.displayName;
    },
    initials() {
      return profile.displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join('')
        .toUpperCase();
    },
    shouldReloadForStorageKey() {
      return false;
    },
    invalidateAuthority,
  });
}

export async function createApplicationContext({
  runtimeMode = runtimeModeFromDocument(document),
  authenticationBootstrap,
  requiredProjectionTimeoutMs = REQUIRED_PROJECTION_TIMEOUT_MS,
  optionalProjectionTimeoutMs = OPTIONAL_PROJECTION_TIMEOUT_MS,
} = {}) {
  const requiredTimeout = normalizedOptionalProjectionTimeout(requiredProjectionTimeoutMs);
  const optionalTimeout = normalizedOptionalProjectionTimeout(optionalProjectionTimeoutMs);
  if (typeof authenticationBootstrap !== 'function') {
    throw new TypeError('AUTHENTICATION_BOOTSTRAP_REQUIRED');
  }
  const authentication = await authenticationBootstrap();
  let status = authentication?.status;
  let session = authentication?.session || null;
  let demoControlSession = runtimeMode === RUNTIME_MODE.DEMO ? session : null;
  let demoTenants = authentication?.tenants || EMPTY_REQUESTS;
  let profile = EMPTY_PROFILE;
  let catalog = EMPTY_CATALOG;
  let requests = EMPTY_REQUESTS;
  let notifications = EMPTY_NOTIFICATIONS;
  if (status === PRODUCTION_AUTH_STATUS.AUTHENTICATED && !authentication?.runtime?.apiClient) {
    status = PRODUCTION_AUTH_STATUS.UNAVAILABLE;
    session = null;
  } else if (status === PRODUCTION_AUTH_STATUS.AUTHENTICATED
    && (session?.tenant?.status === PRODUCTION_TENANT_STATUS.ONBOARDING
      || runtimeMode === RUNTIME_MODE.PRODUCTION && session?.tenant?.status === PRODUCTION_TENANT_STATUS.READY)) {
    // All ready sessions skip active-only reads. Only authorized administrators can enter setup.
    // This creates no business data, role or active-Tenant authority.
  } else if (status === PRODUCTION_AUTH_STATUS.AUTHENTICATED) {
    const persistence = createProductionPersistence({ apiClient: authentication.runtime.apiClient });
    try {
      const [required, optional] = await Promise.all([
        loadBoundedProjection((signal) => Promise.all([
          persistence.loadProfile({ signal }),
          persistence.loadCatalog({ signal }),
          persistence.listOwnRequests({ signal }),
        ]), requiredTimeout),
        Promise.allSettled([
          loadBoundedProjection(
            (signal) => persistence.listNotifications({ signal }),
            optionalTimeout,
          ),
        ]),
      ]);
      [profile, catalog, requests] = required;
      const [notificationResult] = optional;
      if (
        notificationResult.status === 'rejected'
        && authorityFailureCode(notificationResult.reason)
      ) throw notificationResult.reason;
      if (notificationResult.status === 'fulfilled') notifications = notificationResult.value;
    } catch (error) {
      const authorityFailure = authorityFailureCode(error) !== null;
      status = authorityFailure
        ? PRODUCTION_AUTH_STATUS.UNAUTHENTICATED
        : PRODUCTION_AUTH_STATUS.UNAVAILABLE;
      session = null;
      const readyDemoBusinessDenial = runtimeMode === RUNTIME_MODE.DEMO
        && authorityFailureCode(error) === 'HTTP_403'
        && error?.cause?.serverCode === 'TENANT_UNAVAILABLE'
        && demoControlSession?.tenant?.status === 'ready'
        && authentication.runtime.status?.() === PRODUCTION_AUTH_STATUS.AUTHENTICATED;
      if (authorityFailure && !readyDemoBusinessDenial) {
        demoControlSession = null;
        demoTenants = EMPTY_REQUESTS;
      }
      profile = EMPTY_PROFILE;
      catalog = EMPTY_CATALOG;
      requests = EMPTY_REQUESTS;
      notifications = EMPTY_NOTIFICATIONS;
    }
  }
  return createApplicationContextFromState({
    runtimeMode,
    productionSession: session,
    productionAuthenticationStatus: status,
    authenticationRuntime: authentication?.runtime || null,
    demoControlSession,
    demoTenants,
    serverProfile: profile,
    serverCatalog: catalog,
    serverRequests: requests,
    serverNotifications: notifications,
    requiredProjectionTimeoutMs: requiredTimeout,
    optionalProjectionTimeoutMs: optionalTimeout,
  });
}
