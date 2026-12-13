import { createServerDraftStore, createServerEmployeeApplication } from './employee/index.js';
import { createServerManagerApplication } from './manager/index.js';
import { createApplicationContext } from './platform/application-context.js';
import { createAppShell, renderAppBootstrapLoading } from './platform/app-shell.js';
import { createMicrosoft365ConnectionApi } from './platform/microsoft365-connection-api.js';
import {
  createTenantAuditApi,
  createTenantCapabilitiesApi,
} from './platform/tenant-admin-operations-api.js';
import {
  applyTenantPresentationToDocument,
  discoverCateringConfiguration,
  discoverCateringCatalogueAssignments,
  discoverCateringOrders,
  discoverCateringDelivery,
  createTenantBookingPolicySettingsApi,
  createTenantCatalogueSettingsApi,
  createTenantCostAllocationSettingsApi,
  createPresentationRefreshingOrganizationSettings,
  createTenantLocationSettingsApi,
  createTenantOrganizationSettingsApi,
  createTenantPresentationApi,
  createTenantPresentationRuntime,
} from './platform/server-tenant-settings-api.js';
import { createTenantUserAdministrationApi } from './platform/tenant-user-administration-api.js';
import {
  clearTenantAdminRoute,
  createServerTenantAdminOnboardingRuntime,
  createTenantAdminApplication,
  isTenantAdminRoute,
} from './tenant-admin/server.js';

const APP_BUILD = '2026.09.19.92';
const OPTIONAL_PROJECTION_TIMEOUT_MS = 5_000;
const appRoot = document.getElementById('app');

function normalizedOptionalProjectionTimeout(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 30_000
    ? value
    : OPTIONAL_PROJECTION_TIMEOUT_MS;
}

export async function bootstrapCustomerApplication({
  runtimeMode,
  authenticationBootstrap,
  microsoft365ConnectionFactory = createMicrosoft365ConnectionApi,
  invitationAdministrationFactory = null,
  syntheticOnboardingFactory = null,
  optionalProjectionTimeoutMs = OPTIONAL_PROJECTION_TIMEOUT_MS,
} = {}) {
  if (typeof microsoft365ConnectionFactory !== 'function') {
    throw new TypeError('MICROSOFT365_CONNECTION_FACTORY_REQUIRED');
  }
  if (invitationAdministrationFactory!==null && typeof invitationAdministrationFactory!=='function') {
    throw new TypeError('CUSTOMER_INVITATION_FACTORY_INVALID');
  }
  if (syntheticOnboardingFactory!==null && typeof syntheticOnboardingFactory!=='function') {
    throw new TypeError('SYNTHETIC_ONBOARDING_FACTORY_INVALID');
  }
  const optionalTimeout = normalizedOptionalProjectionTimeout(optionalProjectionTimeoutMs);
  renderAppBootstrapLoading();
  const context = await createApplicationContext({
    runtimeMode,
    authenticationBootstrap,
    optionalProjectionTimeoutMs: optionalTimeout,
  });
  let shell;
  const onAuthorityFailure = (error) => shell?.invalidateAuthorityProjection(error) || false;
  let initialAuthorityFailure = null;

  const setPageHeading = (title, subtitle) => shell.setPageHeading(title, subtitle);
  const authentication = context.authenticationRuntime();
  let serverPersistence = context.serverPersistence();
  const canReadOrManageLocations = context.canManageRoomBusiness()
    || context.hasTenantAdminPermission('tenant:configure');
  const locationSettings = authentication && canReadOrManageLocations
    ? createTenantLocationSettingsApi({ apiClient: authentication.apiClient })
    : null;
  const catalogueSettings = authentication && context.canManageTenantCatalogue()
    ? createTenantCatalogueSettingsApi({ apiClient: authentication.apiClient })
    : null;
  const tenantSettingsAdapters = context.isTenantAdmin() && authentication
    ? Object.freeze({
      organization: createTenantOrganizationSettingsApi({ apiClient: authentication.apiClient }),
      locations: locationSettings,
      bookingPolicies: Object.freeze({
        ...createTenantBookingPolicySettingsApi({ apiClient: authentication.apiClient }),
        loadReferenceCatalog: serverPersistence.loadCatalog,
      }),
      costAllocation: createTenantCostAllocationSettingsApi({ apiClient: authentication.apiClient }),
    })
    : Object.freeze({});
  const tenantPresentationAdapter = context.isAuthenticated() && !context.isAwaitingActivation() && authentication
    ? createTenantPresentationApi({ apiClient: authentication.apiClient })
    : null;
  const tenantPresentation = createTenantPresentationRuntime({
    adapter: tenantPresentationAdapter,
    refreshTimeoutMs: optionalTimeout,
  });
  let syntheticOnboarding = null;
  let cateringConfiguration = null;
  let cateringAssignments = null;
  let cateringOrders = null;
  let cateringDelivery = null;
  try {
    await tenantPresentation.refresh();
    syntheticOnboarding = context.isTenantAdmin() && authentication && syntheticOnboardingFactory
      ? await syntheticOnboardingFactory({ apiClient: authentication.apiClient,timeoutMs: optionalTimeout }) : null;
    cateringConfiguration = await discoverCateringConfiguration({ context, authentication, timeoutMs: optionalTimeout });
    cateringAssignments = await discoverCateringCatalogueAssignments({ context, authentication, timeoutMs: optionalTimeout });
    cateringOrders = await discoverCateringOrders({ context, authentication, timeoutMs: optionalTimeout });
    cateringDelivery = await discoverCateringDelivery({ context, authentication, orders: cateringOrders, timeoutMs: optionalTimeout });
  } catch (error) {
    if (!context.invalidateAuthority(error)) throw error;
    serverPersistence = null;
    initialAuthorityFailure = error;
  }
  const effectiveTenantSettingsAdapters = Object.hasOwn(tenantSettingsAdapters, 'organization')
    ? Object.freeze({
      ...tenantSettingsAdapters,
      organization: createPresentationRefreshingOrganizationSettings({
        organizationSettings: tenantSettingsAdapters.organization,
        presentationRuntime: tenantPresentation,
      }),
    })
    : tenantSettingsAdapters;
  const employee = serverPersistence
    ? createServerEmployeeApplication({
      appRoot,
      setPageHeading,
      persistence: serverPersistence,
      onNavigate: (view) => shell.setView(view),
      draftStore: createServerDraftStore({
        tenantId: context.tenantId(),
        userId: context.userId(),
        sessionExpiresAt: context.sessionExpiresAt(),
      }),
      onAuthorityFailure,
    })
    : null;
  const manager = serverPersistence && context.isManager() && locationSettings && catalogueSettings
    ? createServerManagerApplication({
      appRoot,
      setPageHeading,
      persistence: serverPersistence,
      locations: locationSettings,
      catalogue: catalogueSettings,
      cateringAssignments,
      cateringOrders,
      cateringDelivery,
      demoWorklistEnabled: context.isDemoRuntime()
        && context.tenantId() === '20000000-0000-4000-8000-000000000002',
      onAuthorityFailure,
    })
    : null;
  const tenantUserAdministration = context.isTenantAdmin() && authentication
    ? createTenantUserAdministrationApi({
      apiClient: authentication.apiClient,
      microsoftRoleMappingsEnabled: !syntheticOnboarding,
    })
    : null;
  const invitations = tenantUserAdministration && invitationAdministrationFactory && !syntheticOnboarding
    ? invitationAdministrationFactory({ apiClient: authentication.apiClient }) : null;
  const tenantAudit = context.isTenantAdmin() && authentication
    ? createTenantAuditApi({ apiClient: authentication.apiClient })
    : null;
  const tenantCapabilities = context.isTenantAdmin() && authentication
    ? createTenantCapabilitiesApi({ apiClient: authentication.apiClient })
    : null;
  const microsoft365Connection = context.isTenantAdmin() && authentication
    ? microsoft365ConnectionFactory({ apiClient: authentication.apiClient })
    : null;
  const onboardingRuntime = context.isTenantAdmin()
    ? createServerTenantAdminOnboardingRuntime({
      apiClient: authentication?.apiClient,
      connectionApi: microsoft365Connection,
      persistence: serverPersistence,
    })
    : null;
  const tenantAdmin = tenantUserAdministration
    ? createTenantAdminApplication({
      context,
      appRoot,
      setPageHeading,
      sectionAdapters: Object.freeze({
        ...effectiveTenantSettingsAdapters,
        users: invitations ? Object.freeze({ ...tenantUserAdministration,invitations }) : tenantUserAdministration,
        microsoft365: Object.freeze({
          connection: microsoft365Connection,
          onboardingRuntime,
        }),
        syntheticCalendar: syntheticOnboarding,
        catering: cateringConfiguration,
        capabilities: tenantCapabilities,
        audit: tenantAudit,
      }),
      onAuthorityFailure,
    })
    : null;

  shell = createAppShell({
    context,
    employee,
    manager,
    tenantAdmin,
    authentication,
    tenantPresentation,
    onViewChange: (nextView) => {
      if (nextView !== 'tenantAdmin') clearTenantAdminRoute();
    },
  });

  function render() {
    shell.render();
    document.documentElement.dataset.appBuild = APP_BUILD;
  }

  let presentationRenderFrame = 0;
  let renderedPresentation = tenantPresentation.current();
  tenantPresentation.subscribe((snapshot, reason) => {
    const needsLocalizationRender = snapshot.presentation.defaultLocale
      !== renderedPresentation.presentation.defaultLocale
      || snapshot.presentation.defaultCurrency !== renderedPresentation.presentation.defaultCurrency;
    renderedPresentation = snapshot;
    if (!context.isAuthenticated()) return;
    // A background presentation refresh must not replace an in-progress settings form.
    applyTenantPresentationToDocument(document, snapshot);
    if (reason === 'organization-write' || !needsLocalizationRender) return;
    if (presentationRenderFrame) cancelAnimationFrame(presentationRenderFrame);
    presentationRenderFrame = requestAnimationFrame(() => {
      presentationRenderFrame = 0;
      if (!context.isAuthenticated()) return;
      render();
    });
  });

  window.addEventListener('conference-language-changed', render);
  window.addEventListener('hashchange', () => {
    if (!isTenantAdminRoute()) return;
    if (!context.isTenantAdmin()) {
      clearTenantAdminRoute();
      return;
    }
    shell.setView('tenantAdmin');
  });

  if (initialAuthorityFailure) {
    shell.invalidateAuthorityProjection(initialAuthorityFailure);
    document.documentElement.dataset.appBuild = APP_BUILD;
  } else if (tenantAdmin && context.isTenantAdmin() && isTenantAdminRoute()) {
    shell.setView('tenantAdmin');
    document.documentElement.dataset.appBuild = APP_BUILD;
  } else {
    if (isTenantAdminRoute()) clearTenantAdminRoute();
    render();
  }

  return Object.freeze({ context, shell, tenantPresentation });
}
