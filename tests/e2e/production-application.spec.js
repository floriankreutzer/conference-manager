import { expect, test } from '@playwright/test';
import { asProductionHtml } from './fixtures/production-html.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionUtcInstant } from '../../src/core/production-time.js';
import { applicationProjectionPayload } from './fixtures/application-projections.js';
import { attachGuestPrintEvidence } from './fixtures/guest-print-evidence.js';
import { attachCustomerScreenEvidence } from './fixtures/customer-screen-evidence.js';
import { expectRequestCardReflow, expectSubmissionNoticeReflow, requestSummaryViewportEvidence } from './fixtures/request-card-layout.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'https://conference.test';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const CSRF_TOKEN = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const REQUEST_ID = '66666666-6666-4666-8666-666666666666';
const REPEAT_SOURCE_ID = '77777777-7777-4777-8777-777777777777';
const API_REQUEST_ID = '33333333-3333-4333-8333-333333333333';
const PROVIDER_TENANT_ID = '44444444-4444-4444-8444-444444444444';

function microsoftHealth(capability, connection) {
  const revoked = connection.status === 'revoked';
  return {
    capability,
    status: revoked ? 'revoked' : 'not_configured',
    reason: revoked ? connection.reason : null,
    lastCheckedAt: null,
    lastSuccessAt: null,
  };
}

function microsoftConnection(value) {
  const connection = {
    lastVerifiedAt: null,
    requiredPermissions: ['Place.Read.All', 'Calendars.ReadBasic.All'],
    ...value,
  };
  return {
    ...connection,
    capabilities: {
      places: microsoftHealth('places', connection),
      freeBusy: microsoftHealth('free_busy', connection),
      calendarWrite: microsoftHealth('calendar_write', connection),
    },
  };
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}

function sessionPayload(roles) {
  const permissions = ['request:read', 'request:cancel'];
  if (roles.includes('conference_manager')) {
    permissions.push(
      'request:manage',
      'tenant:rooms:business:manage',
      'tenant:catalogue:manage',
    );
  }
  if (roles.includes('tenant_admin')) {
    permissions.push(
      'tenant:configure',
      'tenant:users:manage',
      'tenant:integrations:manage',
      'tenant:audit:read',
    );
  }
  return {
    user: { id: USER_ID },
    tenant: { id: TENANT_ID, status: 'active' },
    roles,
    permissions,
    session: { expiresAt: '2099-09-24T12:00:00.000Z' },
    csrfToken: CSRF_TOKEN,
  };
}

function presentationPayload() {
  return {
    schemaVersion: 1,
    revision: 1,
    presentation: {
      displayName: 'Conference Manager',
      defaultLocale: 'de-DE',
      defaultCurrency: 'EUR',
      branding: { logoPreset: 'product-default', accentToken: 'default' },
    },
  };
}

function catalogPayload(timeZone = 'Europe/Berlin') {
  return {
    schemaVersion: 1,
    catalog: {
      sites: [{ id: 'berlin', name: 'Berlin', active: true, timeZone }],
      rooms: [{
        id: 'room-a', siteId: 'berlin', name: 'Room A', capacity: 12, active: true,
        description: 'Tageslicht und variable Bestuhlung · <b>Nur Text</b>',
        price: { amountMinor: 0, currency: 'EUR' },
        equipment: ['Display', 'Whiteboard'],
        floorplanAssetId: 'floorplan-room-a',
        mediaAssetIds: ['room-a-front'],
      }],
      services: [],
      equipment: [],
      cateringPackages: [],
      cateringItems: [],
    },
  };
}

function locationSettingsPayload() {
  return {
    locations: {
      schemaVersion: 2,
      revision: 1,
      configuration: {
        sites: [{
          id: 'berlin', name: 'Berlin', active: true, timeZone: 'Europe/Berlin', address: null,
          guestInformation: null, guestPublicValues: null,
        }],
        rooms: [{
          id: 'room-a',
          siteId: 'berlin',
          name: 'Room A',
          capacity: 12,
          active: true,
          floor: '1',
          equipment: [],
          accessibility: [],
          serviceIds: [],
          cateringPackageIds: [],
          floorplanAssetId: null,
          mediaAssetIds: [], guestPublicValues: null,
        }],
      },
      providerContext: [],
    },
  };
}

function locationSettingsProjection(settings, schemaVersion) {
  return {
    ...settings,
    schemaVersion,
    configuration: {
      ...settings.configuration,
      sites: settings.configuration.sites.map((site) => {
        if (schemaVersion === 3) return structuredClone(site);
        if (schemaVersion === 2) {
          const { guestPublicValues: omitted, ...v2 } = site;
          return v2;
        }
        const { guestInformation: omitted, guestPublicValues: omittedPublic, ...legacy } = site;
        return legacy;
      }),
      rooms: settings.configuration.rooms.map((room) => {
        if (schemaVersion === 3) return structuredClone(room);
        const { guestPublicValues: omitted, ...legacy } = room;
        return legacy;
      }),
    },
  };
}

function catalogueSettingsPayload(catalogue = null) {
  return {
    schemaVersion: 1,
    revision: 1,
    catalogue: catalogue || {
      services: [],
      equipment: [],
      cateringItems: [{
        id: 'item-coffee',
        name: 'Coffee',
        description: null,
        price: { amountMinor: 250, currency: 'EUR' },
        active: true,
        order: 1,
        siteIds: [],
        roomIds: [],
      }],
      cateringPackages: [{
        id: 'package-coffee',
        name: 'Coffee package',
        description: null,
        price: { amountMinor: 500, currency: 'EUR' },
        active: true,
        order: 1,
        siteIds: [],
        roomIds: [],
        itemIds: ['item-coffee'],
        variants: [],
      }],
      roomPrices: [{ roomId: 'room-a', price: { amountMinor: 2_500, currency: 'EUR' } }],
    },
  };
}

function publicRequest(value) {
  if (value.schemaVersion === 2 || value.schemaVersion === 3) return value;
  return {
    schemaVersion: 1,
    version: value.version ?? 1,
    ...value,
    createdAt: value.createdAt ?? value.updatedAt,
    details: null,
    pricing: null,
    configurationRevisions: null,
    policy: null,
    allocations: null,
  };
}

function appliedRequest(current, change, submittedRequest = null) {
  const request = submittedRequest || {
    title: 'Updated conference', roomId: change.roomId, startsAt: change.startsAt, endsAt: change.endsAt,
    internalParticipants: change.internalParticipants, externalParticipants: change.externalParticipants,
    serviceIds: [], catering: { participantCount: 0, packageSelection: null, itemQuantities: [] },
    dietaryRequirements: null, specialRequirements: null, allocations: [],
    configurationRevisions: {
      organization: 1, locations: 1, catalogue: 1, bookingPolicies: 1, costAllocation: 1,
    },
  };
  const proposedRequest = {
    schemaVersion: 2, version: (current.version ?? 1) + 1, id: current.id,
    roomId: change.roomId, status: 'Confirmed', statusReason: null,
    startsAt: change.startsAt, endsAt: change.endsAt,
    internalParticipants: change.internalParticipants, externalParticipants: change.externalParticipants,
    statusChangedAt: '2026-08-26T11:00:00.000Z', createdAt: current.createdAt ?? current.updatedAt,
    updatedAt: '2026-08-26T11:00:00.000Z',
    details: {
      title: request.title,
      specialRequirements: request.specialRequirements,
      dietaryRequirements: request.dietaryRequirements,
      serviceIds: request.serviceIds,
      ...(Array.isArray(request.equipmentIds) ? { equipmentIds: request.equipmentIds } : {}),
      catering: request.catering,
    },
    pricing: {
      currency: 'EUR', totalMinor: 0,
      breakdown: { roomMinor: 0, servicesMinor: 0, cateringPackageMinor: 0, cateringItemsMinor: 0 },
      room: { id: change.roomId, siteId: 'berlin', name: 'Room A', price: { amountMinor: 0, currency: 'EUR' } },
      services: [], catering: { participantCount: request.catering.participantCount, packageSelection: null, items: [] },
    },
    configurationRevisions: request.configurationRevisions,
    policy: {
      policyVersionId: 'policy-1', effectiveFrom: '2026-01-01T00:00:00.000Z',
      evaluatedAt: '2026-08-27T12:00:00.000Z',
      rules: {
        minimumLeadTimeMinutes: 0, maximumAdvanceMinutes: 527040,
        cancellationWindowMinutes: 0, changeWindowMinutes: 0, maximumParticipants: 500,
        allowedSiteIds: [], allowedRoomIds: [], allowedServiceIds: [],
      },
    },
    allocations: {
      schemaVersion: 1, configurationRevision: 1, snapshottedAt: '2026-08-27T12:00:00.000Z',
      model: 'percentage_basis_points', totalBasisPoints: 0, totalMinor: 0,
      allocatedMinor: 0, unallocatedMinor: 0, currency: 'EUR', entries: [],
    },
  };
  return { request, proposedRequest };
}

function requestRef(value) {
  return {
    id: value.id, schemaVersion: value.schemaVersion ?? 1,
    version: value.version ?? 1, status: value.status,
  };
}

async function productionHtml() {
  const source = await readFile(path.join(ROOT, 'index.html'), 'utf8');
  return asProductionHtml(source);
}

async function installProductionApplicationFixture(page, {
  roles = ['employee'],
  ownRequestIds = null,
  timeZone = 'Europe/Berlin',
  catalog = catalogPayload(timeZone),
  catalogLocationsRevision = 1,
  allocationRequired = false,
  catalogueSettings: initialCatalogueSettings = null,
  locations: initialLocations = null,
  bookingChange: initialBookingChange = null,
  bookingChangeProposalError = null,
  availabilityResponses = [{ available: true, conflictCount: 0 }],
  requestCreateErrors = [],
  loseCreatedResponse = false,
  workflowStartError = null,
  holdWorkflowStart = false,
  requestRoomContext = undefined,
  requestRoomContextSchemaVersion = null,
  holdAvailability = false,
  holdBookingDecision = false,
  holdBookingProposal = false,
  holdCatalogueSave = false,
  holdLocationSave = false,
  holdReport = false,
  holdRequestHistory = false,
  holdRoomContext = false,
  holdSession = false,
  holdTransition = false,
  locationSaveError = null,
  microsoft365 = null,
  session = null,
  showApplyingDuringBookingDecision = false,
  transitionError = null,
} = {}) {
  const writes = [];
  const decisionWrites = [];
  const availabilityChecks = [];
  const bulkWrites = [];
  const catalogueWrites = [];
  const locationWrites = [];
  const roomMediaUploads = [];
  const reportReads = [];
  const requestHistoryReads = [];
  const requestListReads = [];
  const roomContextReads = [];
  const catalogReads = [];
  const requestEnvelopes = [];
  const workflowWrites = [];
  const workflows = new Map();
  let releaseWorkflowStart = () => {};
  const workflowStartGate = holdWorkflowStart
    ? new Promise((resolve) => { releaseWorkflowStart = resolve; }) : null;
  let catalogueSettings = structuredClone(
    initialCatalogueSettings ?? catalogueSettingsPayload().catalogue,
  );
  let catalogueSettingsRevision = 1;
  let locationSettings = structuredClone(initialLocations ?? locationSettingsPayload().locations);
  let applicationCatalog = structuredClone(catalog);
  let applicationCatalogLocationsRevision = catalogLocationsRevision;
  let requests = [];
  let bookingChange = initialBookingChange;
  let releaseSession = () => {};
  const sessionGate = holdSession
    ? new Promise((resolve) => { releaseSession = resolve; })
    : null;
  let releaseAvailability = () => {};
  const availabilityGate = holdAvailability
    ? new Promise((resolve) => { releaseAvailability = resolve; })
    : null;
  let releaseBookingDecision = () => {};
  const bookingDecisionGate = holdBookingDecision
    ? new Promise((resolve) => { releaseBookingDecision = resolve; })
    : null;
  let releaseBookingProposal = () => {};
  const bookingProposalGate = holdBookingProposal
    ? new Promise((resolve) => { releaseBookingProposal = resolve; })
    : null;
  let releaseCatalogueSave = () => {};
  const catalogueSaveGate = holdCatalogueSave
    ? new Promise((resolve) => { releaseCatalogueSave = resolve; })
    : null;
  let releaseLocationSave = () => {};
  const locationSaveGate = holdLocationSave
    ? new Promise((resolve) => { releaseLocationSave = resolve; })
    : null;
  let releaseTransition = () => {};
  const transitionGate = holdTransition
    ? new Promise((resolve) => { releaseTransition = resolve; })
    : null;
  let releaseReport = () => {};
  const reportGate = holdReport
    ? new Promise((resolve) => { releaseReport = resolve; })
    : null;
  let releaseRequestHistory = () => {};
  const requestHistoryGate = holdRequestHistory
    ? new Promise((resolve) => { releaseRequestHistory = resolve; })
    : null;
  let releaseRoomContext = () => {};
  const roomContextGate = holdRoomContext
    ? new Promise((resolve) => { releaseRoomContext = resolve; })
    : null;
  let availabilityIndex = 0;
  let requestCreateIndex = 0;
  let nextRequestRead = null;
  let nextRequestReadFailure = null;
  let nextCatalogLoad = null;
  let catalogContextSequence = 0;
  const catalogLoadsByContext = new Map();

  function catalogLoadSnapshot(context, gate = null) {
    return {
      context,
      gate,
      catalog: structuredClone(applicationCatalog),
      locationsRevision: applicationCatalogLocationsRevision,
    };
  }

  function holdNextCatalogLoad() {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const context = `fixture_catalog_context_${++catalogContextSequence}`;
    nextCatalogLoad = catalogLoadSnapshot(context, gate);
    return { context, release };
  }

  function replaceCatalog(
    nextCatalog,
    { locationsRevision = applicationCatalogLocationsRevision } = {},
  ) {
    applicationCatalog = structuredClone(nextCatalog);
    applicationCatalogLocationsRevision = locationsRevision;
  }

  function holdNextRequestRead() {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    nextRequestRead = {
      gate,
      snapshot: requests.map((entry) => structuredClone(entry)),
    };
    return release;
  }

  function failNextRequestRead(status = 503) {
    nextRequestReadFailure = { gate: Promise.resolve(), status };
  }

  function holdNextFailingRequestRead(status = 503) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    nextRequestReadFailure = { gate, status };
    return release;
  }

  function replaceRequests(nextRequests) {
    requests = nextRequests.map((entry) => structuredClone(entry));
  }

  // Detached windows have their own Page; static print resources share the context.
  const printShell = await readFile(path.join(ROOT, 'src/shared/detached-print.html'), 'utf8');
  await page.context().route(`${ORIGIN}/src/shared/detached-print.html`, async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: printShell });
  });
  await page.context().route(`${ORIGIN}/assets/{tokens,employee-ux}.css`, async (route) => {
    const filePath = path.join(ROOT, new URL(route.request().url()).pathname);
    await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: await readFile(filePath) });
  });

  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname === '/api/v1/session') {
      if (sessionGate) await sessionGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(session || sessionPayload(roles)),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/presentation' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(presentationPayload()),
      });
      return;
    }

    const roomMediaUpload = url.pathname.match(
      /^\/api\/v1\/tenant\/rooms\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/media$/,
    );
    if (roomMediaUpload && request.method() === 'POST') {
      roomMediaUploads.push({
        roomId: roomMediaUpload[1],
        csrf: request.headers()['x-csrf-token'],
        contentType: request.headers()['content-type'],
        bytes: request.postDataBuffer(),
      });
      await route.fulfill({
        status: 201,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ assetId: '11111111-1111-4111-8111-111111111111' }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/locations' && request.method() === 'GET') {
      const schemaVersion = Number(url.searchParams.get('schemaVersion') || 1);
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ locations: locationSettingsProjection(locationSettings, schemaVersion) }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/locations' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      locationWrites.push({ csrf: request.headers()['x-csrf-token'], body });
      if (locationSaveGate) await locationSaveGate;
      if (locationSaveError) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            error: {
              code: 'TENANT_SETTINGS_REVISION_CONFLICT',
              currentRevision: locationSaveError.currentRevision || 2,
              requestId: API_REQUEST_ID,
            },
          }),
        });
        return;
      }
      const guestBySite = new Map(locationSettings.configuration.sites.map((site) => [
        site.id, site.guestInformation,
      ]));
      const configuration = body.schemaVersion === 3
        ? body.configuration
        : {
          ...body.configuration,
          sites: body.configuration.sites.map((site) => ({
            ...site,
            guestInformation: guestBySite.get(site.id) ?? null,
            guestPublicValues: locationSettings.configuration.sites
              .find((existing) => existing.id === site.id)?.guestPublicValues ?? null,
          })),
          rooms: body.configuration.rooms.map((room) => ({
            ...room, guestPublicValues: locationSettings.configuration.rooms
              .find((existing) => existing.id === room.id)?.guestPublicValues ?? null,
          })),
        };
      locationSettings = {
        ...locationSettings,
        revision: body.expectedRevision + 1,
        configuration,
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          locations: locationSettingsProjection(locationSettings, body.schemaVersion),
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/locations/history' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ history: [] }),
      });
      return;
    }

    if (
      url.pathname === '/api/v1/tenant/settings/locations/bulk/rooms/validate'
      && request.method() === 'POST'
    ) {
      const body = request.postDataJSON();
      bulkWrites.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 1,
          valid: true,
          changed: true,
          sourceRevision: locationSettings.revision,
          errors: [],
          receipt: { id: 'bulk-receipt-1', expiresAt: '2099-09-24T12:00:00.000Z' },
        }),
      });
      return;
    }

    if (
      url.pathname === '/api/v1/tenant/settings/locations/bulk/rooms/apply'
      && request.method() === 'POST'
    ) {
      const body = request.postDataJSON();
      bulkWrites.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      locationSettings = { ...locationSettings, revision: locationSettings.revision + 1 };
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(locationSettingsProjection(locationSettings, 1)),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/cost-allocation' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          costAllocation: {
            schemaVersion: 1,
            revision: 1,
            configuration: { allocationRequired: false, costCenters: [] },
          },
        }),
      });
      return;
    }

    if (
      url.pathname === '/api/v1/tenant/settings/cost-allocation/history'
      && request.method() === 'GET'
    ) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ history: [] }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/catalogue' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          ...catalogueSettingsPayload(catalogueSettings),
          revision: catalogueSettingsRevision,
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/catalogue' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      catalogueWrites.push({ csrf: request.headers()['x-csrf-token'], body });
      if (catalogueSaveGate) await catalogueSaveGate;
      if (body.expectedRevision !== catalogueSettingsRevision) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            error: {
              code: 'TENANT_SETTINGS_REVISION_CONFLICT',
              currentRevision: catalogueSettingsRevision,
              requestId: API_REQUEST_ID,
            },
          }),
        });
        return;
      }
      catalogueSettings = body.catalogue;
      catalogueSettingsRevision += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          ...catalogueSettingsPayload(catalogueSettings),
          revision: catalogueSettingsRevision,
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/tenant/settings/catalogue/history' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 1, revisions: [], nextBeforeRevision: null }),
      });
      return;
    }

    if (
      request.method() === 'GET'
      && ['/api/v1/application/profile', '/api/v1/application/notifications']
        .includes(url.pathname)
    ) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(applicationProjectionPayload(url, { displayName: 'Demo Employee' })),
      });
      return;
    }

    if (url.pathname === '/api/v1/application/catalog' && request.method() === 'GET') {
      const section = url.searchParams.get('section');
      const requestedContext = url.searchParams.get('context');
      let catalogLoad = requestedContext === null
        ? null
        : catalogLoadsByContext.get(requestedContext);
      if (catalogLoad === undefined) {
        await route.fulfill({ status: 409, body: 'Unknown catalog context' });
        return;
      }
      if (catalogLoad === null) {
        catalogLoad = nextCatalogLoad || catalogLoadSnapshot(
          `fixture_catalog_context_${++catalogContextSequence}`,
        );
        nextCatalogLoad = null;
        catalogLoadsByContext.set(catalogLoad.context, catalogLoad);
      }
      catalogReads.push({ context: catalogLoad.context, section });
      if (catalogLoad.gate) await catalogLoad.gate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          configurationRevisions: {
            organization: 1,
            locations: catalogLoad.locationsRevision,
            catalogue: 1,
            bookingPolicies: 1,
            costAllocation: 1,
          },
          bookingPolicy: {
            policyVersionId: 'policy-1',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            evaluatedAt: '2026-08-27T12:00:00.000Z',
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
          costAllocation: { allocationRequired },
          context: catalogLoad.context,
          section,
          entries: catalogLoad.catalog.catalog[section] || [],
          page: { limit: 10, complete: true, nextCursor: null },
        }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/tenant/users' && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ users: [], nextAfterId: null }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/integrations/microsoft365/connect') {
      const failure = microsoft365.connectError;
      if (failure) {
        await route.fulfill({
          status: failure.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: failure.code, requestId: 'fixture-request' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          authorizationUrl: `https://login.microsoftonline.com/${PROVIDER_TENANT_ID}/v2.0/adminconsent?client_id=fixture`,
          expiresAt: '2026-08-25T12:10:00.000Z',
          requestId: API_REQUEST_ID,
        }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/integrations/microsoft365') {
      const failure = request.method() === 'DELETE' ? microsoft365.disconnectError : null;
      if (failure) {
        await route.fulfill({
          status: failure.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: failure.code, requestId: 'fixture-request' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ connection: microsoftConnection(microsoft365.connection), requestId: API_REQUEST_ID }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/integrations/microsoft365/verify') {
      const failure = microsoft365.verifyError;
      await route.fulfill({
        status: failure?.status || 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(failure
          ? { error: { code: failure.code, requestId: 'fixture-request' } }
          : { connection: microsoftConnection(microsoft365.connection), requestId: API_REQUEST_ID }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/integrations/microsoft365/room-mappings') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ mappings: [], requestId: API_REQUEST_ID }),
      });
      return;
    }

    if (microsoft365 && url.pathname === '/api/v1/integrations/microsoft365/pilot-readiness') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          readiness: {
            tenantStatus: 'onboarding',
            ready: false,
            checks: {
              tenantIdentityClaimed: true,
              microsoft365Connected: false,
              placesPermissionGranted: false,
              calendarPermissionGranted: false,
              roomImported: false,
              freeBusyVerified: false,
              directoryEntitled: true,
              calendarEntitled: true,
            },
            entitlements: {
              microsoftDirectory: true,
              microsoftCalendar: true,
              microsoftCalendarWrite: false,
            },
          },
          requestId: API_REQUEST_ID,
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/application/room-availability' && request.method() === 'POST') {
      const body = request.postDataJSON();
      availabilityChecks.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      const responseIndex = availabilityIndex;
      const response = availabilityResponses[Math.min(responseIndex, availabilityResponses.length - 1)];
      availabilityIndex += 1;
      if (availabilityGate && responseIndex === 0) await availabilityGate;
      if (response instanceof Error) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ code: 'AVAILABILITY_UNAVAILABLE' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 1, availability: response }),
      });
      return;
    }

    if (url.pathname === '/api/v1/application/requests' && request.method() === 'GET') {
      requestListReads.push(url.searchParams.get('scope'));
      if (nextRequestReadFailure) {
        const failure = nextRequestReadFailure;
        nextRequestReadFailure = null;
        await failure.gate;
        const code = failure.status === 401
          ? 'UNAUTHENTICATED'
          : failure.status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE';
        await route.fulfill({
          status: failure.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code, requestId: API_REQUEST_ID } }),
        });
        return;
      }
      let responseRequests = requests;
      if (nextRequestRead) {
        const pendingRead = nextRequestRead;
        nextRequestRead = null;
        await pendingRead.gate;
        responseRequests = pendingRead.snapshot;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          asOf: '2026-09-24T12:00:00.000Z',
          requests: responseRequests.filter((entry) => !ownRequestIds
            || url.searchParams.get('scope') !== 'own' || ownRequestIds.includes(entry.id)).map(publicRequest),
          page: { limit: 10, complete: true, nextCursor: null },
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/application/reports/requests' && request.method() === 'GET') {
      const fromInclusive = url.searchParams.get('from');
      const toExclusive = url.searchParams.get('to');
      reportReads.push({ fromInclusive, toExclusive });
      if (reportGate) await reportGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          asOf: '2026-09-01T12:00:00.000Z',
          range: { field: 'startsAt', fromInclusive, toExclusive, timeZone: 'UTC' },
          requests: [],
          page: { limit: 10, complete: true, nextCursor: null },
        }),
      });
      return;
    }

    if (url.pathname === '/api/v1/application/request-workflows' && request.method() === 'POST') {
      const key = request.headers()['idempotency-key'];
      workflowWrites.push({ operation: 'start', key, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
      if (workflowStartGate) await workflowStartGate;
      if (workflowStartError) {
        await route.fulfill({ status: workflowStartError,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: 'AUTHORITY_UNAVAILABLE', requestId: API_REQUEST_ID } }) });
        return;
      }
      if (!workflows.has(key)) workflows.set(key, {
        id: workflows.size === 0 ? REQUEST_ID : randomUUID(), status: 'started',
        startedAt: new Date().toISOString(), endedAt: null,
      });
      await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 1, workflow: workflows.get(key), requestId: API_REQUEST_ID }) });
      return;
    }

    const abandonedWorkflow = url.pathname.match(/^\/api\/v1\/application\/request-workflows\/([0-9a-f-]+)\/abandon$/);
    if (abandonedWorkflow && request.method() === 'POST') {
      const id = abandonedWorkflow[1];
      workflowWrites.push({ operation: 'abandon', id, csrf: request.headers()['x-csrf-token'], body: request.postDataJSON() });
      const workflow = [...workflows.values()].find((entry) => entry.id === id);
      if (!workflow || workflow.status === 'submitted') {
        await route.fulfill({ status: 409, contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: 'REQUEST_STATE_CONFLICT', requestId: API_REQUEST_ID } }) });
        return;
      }
      workflow.status = 'abandoned';
      workflow.endedAt ??= new Date().toISOString();
      await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 1, workflow, requestId: API_REQUEST_ID }) });
      return;
    }

    if (url.pathname === '/api/v1/application/requests' && request.method() === 'POST') {
      const envelope = request.postDataJSON();
      const body = envelope.request;
      requestEnvelopes.push(structuredClone(envelope));
      writes.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      const createError = requestCreateErrors[requestCreateIndex];
      requestCreateIndex += 1;
      if (createError) {
        await route.fulfill({
          status: createError.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: createError.code, requestId: 'fixture-request' } }),
        });
        return;
      }
      let created = {
        id: envelope.workflowId ?? REQUEST_ID,
        roomId: body.roomId,
        status: 'Submitted',
        statusReason: null,
        startsAt: body.startsAt,
        endsAt: body.endsAt,
        internalParticipants: body.internalParticipants,
        externalParticipants: body.externalParticipants,
        statusChangedAt: '2026-08-25T20:00:00.000Z',
        updatedAt: '2026-08-25T20:00:00.000Z',
      };
      if (envelope.schemaVersion === 3) {
        const room = applicationCatalog.catalog.rooms.find((entry) => entry.id === body.roomId);
        const equipment = body.equipmentIds.map((id) => (
          applicationCatalog.catalog.equipment.find((entry) => entry.id === id)
        ));
        const roomMinor = room.price.amountMinor;
        const equipmentMinor = equipment.reduce((sum, entry) => sum + entry.price.amountMinor, 0);
        const totalMinor = roomMinor + equipmentMinor;
        created = {
          schemaVersion: 3,
          version: 1,
          ...created,
          createdAt: '2026-08-25T20:00:00.000Z',
          details: {
            title: body.title,
            serviceIds: body.serviceIds,
            equipmentIds: body.equipmentIds,
            catering: body.catering,
            dietaryRequirements: body.dietaryRequirements,
            specialRequirements: body.specialRequirements,
          },
          pricing: {
            currency: room.price.currency,
            totalMinor,
            breakdown: {
              roomMinor,
              servicesMinor: 0,
              equipmentMinor,
              cateringPackageMinor: 0,
              cateringItemsMinor: 0,
            },
            room: {
              id: room.id,
              siteId: room.siteId,
              name: room.name,
              price: room.price,
            },
            services: [],
            equipment: equipment.map((entry) => ({
              equipment: {
                id: entry.id,
                name: entry.name,
                description: entry.description,
                price: entry.price,
              },
              lineTotalMinor: entry.price.amountMinor,
            })),
            catering: { participantCount: body.catering.participantCount, packageSelection: null, items: [] },
          },
          configurationRevisions: body.configurationRevisions,
          policy: {
            policyVersionId: 'policy-1',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            evaluatedAt: '2026-08-27T12:00:00.000Z',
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
          allocations: {
            schemaVersion: 1,
            configurationRevision: body.configurationRevisions.costAllocation,
            snapshottedAt: '2026-08-27T12:00:00.000Z',
            model: 'percentage_basis_points',
            totalBasisPoints: 0,
            totalMinor,
            allocatedMinor: 0,
            unallocatedMinor: totalMinor,
            currency: room.price.currency,
            entries: [],
          },
        };
      }
      requests = [created, ...requests.filter((entry) => entry.id !== created.id)];
      const workflow = [...workflows.values()].find((entry) => entry.id === created.id);
      if (workflow) { workflow.status = 'submitted'; workflow.endedAt = new Date().toISOString(); }
      if (loseCreatedResponse) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 2, request: publicRequest(created), requestId: API_REQUEST_ID }),
      });
      return;
    }

    if (url.pathname === `/api/v1/application/requests/${REQUEST_ID}/resubmissions`
        && request.method() === 'POST') {
      const body = request.postDataJSON();
      writes.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      const createError = requestCreateErrors[requestCreateIndex];
      requestCreateIndex += 1;
      if (createError) {
        if (Number.isSafeInteger(createError.latestVersion) && requests[0]) {
          requests = [{ ...requests[0], version: createError.latestVersion }];
        }
        await route.fulfill({
          status: createError.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: createError.code, requestId: API_REQUEST_ID } }),
        });
        return;
      }
      const current = requests[0];
      const resubmitted = {
        ...current,
        schemaVersion: body.schemaVersion,
        id: REQUEST_ID,
        roomId: body.request.roomId,
        startsAt: body.request.startsAt,
        endsAt: body.request.endsAt,
        internalParticipants: body.request.internalParticipants,
        externalParticipants: body.request.externalParticipants,
        version: body.expectedVersion + 1,
        status: 'Submitted',
        statusReason: null,
        details: {
          ...current.details,
          title: body.request.title,
          specialRequirements: body.request.specialRequirements,
          dietaryRequirements: body.request.dietaryRequirements,
          serviceIds: body.request.serviceIds,
          ...(body.schemaVersion === 3 ? { equipmentIds: body.request.equipmentIds } : {}),
          catering: body.request.catering,
        },
        ...(body.schemaVersion === 3 ? {
          pricing: {
            ...current.pricing,
            breakdown: { ...current.pricing.breakdown, equipmentMinor: 0 },
            equipment: [],
          },
        } : {}),
        configurationRevisions: body.request.configurationRevisions,
      };
      requests = [resubmitted];
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          request: publicRequest(resubmitted),
          requestId: API_REQUEST_ID,
        }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}` && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          request: publicRequest(requests[0]),
          requestId: API_REQUEST_ID,
        }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}/room-context` && request.method() === 'GET') {
      const current = requests[0];
      const activeRoom = applicationCatalog.catalog.rooms.find((entry) => entry.id === current.roomId);
      const activeSite = applicationCatalog.catalog.sites.find((entry) => entry.id === activeRoom?.siteId);
      let currentRoomContext = requestRoomContext === undefined
        ? {
          locationsRevision: 1,
          room: {
            id: activeRoom.id,
            siteId: activeRoom.siteId,
            name: activeRoom.name,
            capacity: activeRoom.capacity,
            active: activeRoom.active,
          },
          site: {
            id: activeSite.id,
            name: activeSite.name,
            active: activeSite.active,
            timeZone: activeSite.timeZone,
          },
        }
        : requestRoomContext;
      const projection = url.searchParams.get('projection');
      const responseSchemaVersion = requestRoomContextSchemaVersion
        ?? (projection === 'guest' ? 3 : 1);
      if (currentRoomContext !== null) {
        const commonRoom = {
          id: currentRoomContext.room.id,
          siteId: currentRoomContext.room.siteId,
          name: currentRoomContext.room.name,
          capacity: currentRoomContext.room.capacity,
          active: currentRoomContext.room.active,
        };
        currentRoomContext = responseSchemaVersion >= 2
          ? {
            locationsRevision: currentRoomContext.locationsRevision,
            room: {
              ...commonRoom,
              floor: responseSchemaVersion === 3 ? null : currentRoomContext.room.floor ?? null,
              accessibility: responseSchemaVersion === 3 ? [] : currentRoomContext.room.accessibility ?? [],
              floorplanAssetId: currentRoomContext.room.floorplanAssetId ?? null,
              mediaAssetIds: currentRoomContext.room.mediaAssetIds ?? [],
              ...(responseSchemaVersion === 3 ? { guestPublicValues: currentRoomContext.room.guestPublicValues ?? null } : {}),
            },
            site: currentRoomContext.site,
            guestPresentation: responseSchemaVersion === 3 && currentRoomContext.guestPresentation
              ? {
                ...currentRoomContext.guestPresentation,
                publicTransport: null, arrival: null, parking: null, reception: null,
                building: null, visitorNotes: null, accessibility: null, wifiNetworkName: null,
              }
              : currentRoomContext.guestPresentation ?? null,
            ...(responseSchemaVersion === 3 ? { guestPublicValues: currentRoomContext.guestPublicValues ?? null } : {}),
          }
          : {
            locationsRevision: currentRoomContext.locationsRevision,
            room: commonRoom,
            site: currentRoomContext.site,
          };
      }
      roomContextReads.push(current.id);
      if (roomContextGate) await roomContextGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: responseSchemaVersion,
          requestRef: requestRef(current),
          currentRoomContext,
          requestId: API_REQUEST_ID,
        }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}/history` && request.method() === 'GET') {
      const current = publicRequest(requests[0]);
      requestHistoryReads.push(current.id);
      if (requestHistoryGate) await requestHistoryGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          requestId: API_REQUEST_ID,
          asOfVersion: current.version,
          history: [{
            version: current.version,
            schemaVersion: current.schemaVersion,
            operation: 'transitioned',
            capturedAt: '2026-08-26T11:00:00.000Z',
            request: current,
          }],
          page: { limit: 10, complete: true, nextCursor: null },
        }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}/transitions` && request.method() === 'POST') {
      const body = request.postDataJSON();
      writes.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body,
        ifMatch: request.headers()['if-match'] });
      if (transitionGate) await transitionGate;
      if (transitionError) {
        await route.fulfill({
          status: transitionError.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: transitionError.code, requestId: API_REQUEST_ID } }),
        });
        return;
      }
      const current = requests[0];
      if (request.headers()['if-match'] !== `"${current.version ?? 1}"`) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: 'REQUEST_STATE_CONFLICT', requestId: API_REQUEST_ID } }),
        });
        return;
      }
      const nextStatus = {
        start_review: 'In Review',
        confirm: 'Confirmed',
        reject: 'Rejected',
        request_change: 'Change Requested',
        cancel: 'Cancelled',
      }[body.transition] || current.status;
      const transitioned = {
        ...current,
        version: (current.version ?? 1) + 1,
        status: nextStatus,
        statusReason: body.reason || null,
      };
      requests = [transitioned];
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ schemaVersion: 2, request: publicRequest(transitioned), requestId: API_REQUEST_ID }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}/booking-change` && request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          result: { change: bookingChange, requestRef: requestRef(requests[0]) },
        }),
      });
      return;
    }

    if (url.pathname === `/api/v1/requests/${REQUEST_ID}/booking-change` && request.method() === 'POST') {
      const body = request.postDataJSON();
      writes.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      if (bookingProposalGate) await bookingProposalGate;
      if (bookingChangeProposalError) {
        await route.fulfill({
          status: bookingChangeProposalError.status,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            error: { code: bookingChangeProposalError.code, requestId: API_REQUEST_ID },
          }),
        });
        return;
      }
      const current = requests[0];
      const change = {
        id: '33333333-3333-4333-8333-333333333333',
        roomId: body.request.roomId,
        startsAt: body.request.startsAt,
        endsAt: body.request.endsAt,
        internalParticipants: body.request.internalParticipants,
        externalParticipants: body.request.externalParticipants,
        rejectionReason: null,
        createdAt: '2026-08-26T10:00:00.000Z',
        updatedAt: '2026-08-26T10:00:00.000Z',
        baseRequestVersion: body.expectedVersion,
      };
      const projection = appliedRequest(current, change, body.request);
      const compositionOnly = current.schemaVersion === 2
        && current.roomId === change.roomId
        && current.startsAt === change.startsAt
        && current.endsAt === change.endsAt;
      bookingChange = {
        ...change,
        status: compositionOnly ? 'applied' : 'pending',
        requestSchemaVersion: 2,
        request: projection.request,
        proposedRequest: projection.proposedRequest,
      };
      const responseChange = bookingChange;
      if (compositionOnly) {
        requests = [projection.proposedRequest];
        bookingChange = null;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          result: { change: responseChange, requestRef: requestRef(requests[0]) },
        }),
      });
      return;
    }

    if (bookingChange && url.pathname === `/api/v1/requests/${REQUEST_ID}/booking-change/${bookingChange.id}/decision` && request.method() === 'POST') {
      const body = request.postDataJSON();
      decisionWrites.push({ path: url.pathname, csrf: request.headers()['x-csrf-token'], body });
      const decidedChange = bookingChange;
      if (showApplyingDuringBookingDecision && body.decision === 'approve') {
        bookingChange = {
          ...decidedChange,
          status: 'applying',
          updatedAt: '2026-08-26T10:30:00.000Z',
        };
      }
      if (bookingDecisionGate) await bookingDecisionGate;
      if (body.decision === 'reject') {
        const rejectedChange = {
          ...decidedChange,
          status: 'rejected',
          rejectionReason: body.reason,
          updatedAt: '2026-08-26T11:00:00.000Z',
        };
        const current = requests[0];
        bookingChange = null;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            schemaVersion: 2,
            result: { change: rejectedChange, requestRef: requestRef(current) },
          }),
        });
        return;
      }
      const applied = appliedRequest(requests[0], decidedChange);
      const appliedChange = {
        ...decidedChange, status: 'applied', updatedAt: '2026-08-26T11:00:00.000Z',
        requestSchemaVersion: 2, request: applied.request, proposedRequest: applied.proposedRequest,
      };
      requests = [applied.proposedRequest];
      bookingChange = null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          schemaVersion: 2,
          result: { change: appliedChange, requestRef: requestRef(requests[0]) },
        }),
      });
      return;
    }

    let relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (!relativePath) relativePath = 'index.html';
    const filePath = path.resolve(ROOT, relativePath);
    if (filePath !== ROOT && !filePath.startsWith(`${ROOT}${path.sep}`)) {
      await route.fulfill({ status: 404, body: 'Not found' });
      return;
    }
    try {
      const body = relativePath === 'index.html'
        ? Buffer.from(await productionHtml(), 'utf8')
        : await readFile(filePath);
      await route.fulfill({ status: 200, contentType: contentType(filePath), body });
    } catch {
      await route.fulfill({ status: 404, body: 'Not found' });
    }
  });

  return {
    availabilityChecks,
    bookingChange: () => bookingChange,
    bulkWrites,
    catalogReads,
    catalogueWrites,
    decisionWrites,
    failNextRequestRead,
    holdNextFailingRequestRead,
    holdNextCatalogLoad,
    holdNextRequestRead,
    locationWrites,
    replaceRequests,
    releaseAvailability,
    releaseBookingDecision,
    releaseBookingProposal,
    releaseCatalogueSave,
    releaseLocationSave,
    releaseReport,
    releaseRequestHistory,
    releaseRoomContext,
    releaseSession,
    releaseTransition,
    replaceCatalog,
    reportReads,
    requestEnvelopes,
    requestHistoryReads,
    requestListReads,
    roomContextReads,
    roomMediaUploads,
    requests: () => requests,
    workflowWrites,
    releaseWorkflowStart,
    writes,
  };
}

function futureDate(days = 14) {
  const value = new Date();
  value.setDate(value.getDate() + days);
  return value.toISOString().slice(0, 10);
}

async function fillEmployeeSchedule(page, {
  title = 'Customer workshop',
  date = futureDate(),
  start = '09:00',
  end = '10:00',
  internal = '1',
  external = '0',
} = {}) {
  await page.locator('#productionTitle').fill(title);
  await page.locator('#productionDate').fill(date);
  await page.locator('#productionStart').fill(start);
  await page.locator('#productionEnd').fill(end);
  await page.locator('#productionInternal').fill(internal);
  await page.locator('#productionExternal').fill(external);
}

async function openEmployeeRoomStep(page, schedule = {}) {
  await fillEmployeeSchedule(page, schedule);
  await page.getByRole('button', { name: 'Weiter' }).click();
}

async function advanceEmployeeToReview(page) {
  for (let step = 3; step <= 6; step += 1) {
    await page.getByRole('button', { name: 'Weiter' }).click();
  }
}

for (const language of ['de', 'en']) {
  test(`CO-308: all six steps keep normal navigation before separately confirmed discard in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    const discardLabel = language === 'de' ? 'Entwurf verwerfen' : 'Discard draft';
    for (let step = 1; step <= 6; step += 1) {
      await expect(page.locator(`[data-step-panel="${step}"]`)).toBeVisible();
      const discard = page.locator('.request-draft-actions').getByRole('button', { name: discardLabel, exact: true });
      await expect(discard).toBeVisible();
      await expect(page.locator('.wizard-actions').getByRole('button', { name: discardLabel, exact: true })).toHaveCount(0);
      expect(await page.locator('.wizard-actions').evaluate((node) => Boolean(
        node.compareDocumentPosition(document.querySelector('.request-draft-actions')) & Node.DOCUMENT_POSITION_FOLLOWING,
      ))).toBe(true);
      await discard.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: language === 'de' ? 'Abbrechen' : 'Cancel', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(discard).toBeFocused();
      await expect(page.locator(`[data-step-panel="${step}"]`)).toBeVisible();
      if (step >= 3) await attachCustomerScreenEvidence(page, testInfo, { screen: String(step + 1).padStart(2, '0'),
        state: 'step-after-cancelled-discard', roles: ['employee'] });
      if (step === 2) {
        await page.getByRole('radio', { name: /Room A/ }).check();
        await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability', exact: true }).click();
      }
      if (step < 6) await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
    }
    expect(fixture.writes).toHaveLength(0);
    expect(fixture.requestEnvelopes).toHaveLength(0);
  });
}

function confirmedRequestFixture(date = futureDate()) {
  return {
    id: REQUEST_ID,
    roomId: 'room-a',
    status: 'Confirmed',
    statusReason: null,
    startsAt: `${date}T07:00:00.000Z`,
    endsAt: `${date}T08:00:00.000Z`,
    internalParticipants: 2,
    externalParticipants: 0,
    statusChangedAt: '2026-08-25T20:00:00.000Z',
    updatedAt: '2026-08-25T20:00:00.000Z',
  };
}

function bookingChangeFixture(status = 'pending') {
  const request = confirmedRequestFixture();
  const change = {
    id: '33333333-3333-4333-8333-333333333333',
    status,
    roomId: request.roomId,
    startsAt: request.startsAt,
    endsAt: request.endsAt,
    internalParticipants: 3,
    externalParticipants: 0,
    rejectionReason: null,
    createdAt: '2026-08-26T10:00:00.000Z',
    updatedAt: '2026-08-26T10:00:00.000Z',
    baseRequestVersion: 1,
  };
  const projection = appliedRequest(request, change);
  return {
    ...change,
    requestSchemaVersion: 2,
    request: projection.request,
    proposedRequest: projection.proposedRequest,
  };
}

function confirmedV2RequestFixture(date) {
  const request = confirmedRequestFixture(date);
  return appliedRequest({ ...request, version: 0 }, request).proposedRequest;
}

for (const language of ['de', 'en']) {
  for (const view of ['requests', 'manager']) {
    test(`CO-315: ${view} uses singular and plural participant copy in ${language}`, async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
      const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
      const source = confirmedV2RequestFixture();
      for (const count of [1, 2]) fixture.requests().push({ ...source,
        id: `66666666-6666-4666-8666-${String(count).padStart(12, '0')}`, internalParticipants: count,
      });
      await page.goto(`${ORIGIN}/`);
      await page.locator(`[data-view="${view}"]`).click();
      for (const count of [1, 2]) {
        const card = page.locator(`[data-production-request-id="66666666-6666-4666-8666-${String(count).padStart(12, '0')}"]`);
        const copy = language === 'de' ? (count === 1 ? '1 teilnehmende Person' : '2 Teilnehmende')
          : (count === 1 ? '1 participant' : '2 participants');
        await expect(card.getByText(copy, { exact: true })).toBeVisible();
      }
      expect(fixture.writes).toHaveLength(0);
    });
  }
}

for (const language of ['de', 'en']) {
  for (const view of ['requests', 'manager']) {
    test(`CO-305: ${view} keeps 27 requests compact with visible critical notes and keyboard details in ${language}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1366, height: 900 });
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
      const source = confirmedV2RequestFixture();
      for (let index = 0; index < 27; index += 1) {
        fixture.requests().push({ ...source, id: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`, details: {
          ...source.details, title: index === 0 ? 'A'.repeat(160) : `Conference ${index}`,
          dietaryRequirements: index === 0 ? 'Nut allergy' : null, specialRequirements: null,
        } });
      }
      await page.route(/\/api\/v1\/application\/requests(?:\?.*)?$/, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const offset = Number(new URL(route.request().url()).searchParams.get('cursor') || 0);
        const next = offset + 10;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          schemaVersion: 2, asOf: '2026-09-24T12:00:00.000Z',
          requests: fixture.requests().slice(offset, next),
          page: { limit: 10, complete: next >= 27, nextCursor: next >= 27 ? null : String(next) },
        }) });
      });
      await page.goto(`${ORIGIN}/`);
      await page.locator(`[data-view="${view}"]`).click();
      const cards = page.locator('[data-production-request-id]');
      await expect(cards).toHaveCount(27);
      await expect(cards.locator('details[open]')).toHaveCount(0);
      const card = cards.first();
      const id = await card.getAttribute('data-production-request-id');
      await expect(card.locator('.request-critical-note')).toContainText('Nut allergy');
      await expect(card.locator('.request-critical-note')).toBeVisible();
      await expect(card.locator('.error-box')).toHaveText(language === 'de'
        ? 'Der Änderungsstatus konnte nicht geladen werden. Änderungen bleiben vorsorglich gesperrt.'
        : 'The change status could not be loaded. Changes remain blocked as a precaution.');
      const cancelLabel = language === 'de' ? 'Anfrage stornieren' : 'Cancel request';
      await expect(card.getByRole('button', { name: cancelLabel, exact: true })).toBeVisible();
      await attachCustomerScreenEvidence(page, testInfo, { screen: view === 'requests' ? '08' : '14',
        state: 'compact-before-expansion', roles: ['employee', 'conference_manager'], fullPage: false });
      await page.evaluate(() => document.fonts.ready);
      // Position the worklist once. Do not scroll individual summaries into view
      // before measuring whether they are simultaneously comparable.
      await card.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
      const density = await requestSummaryViewportEvidence(cards);
      expect(density.viewport).toEqual({ width: 1366, height: 900 });
      expect(density.summaries.filter((entry) => entry.complete).length, JSON.stringify(density))
        .toBeGreaterThanOrEqual(2);
      for (const entry of density.summaries.slice(0, 2)) {
        expect(entry.complete).toBe(true);
        expect(entry.facts).toEqual(['room', 'start', 'end', 'participants', 'status', 'total']);
      }
      await expect(card.getByRole('button', { name: cancelLabel, exact: true })).toBeInViewport({ ratio: 1 });
      await expectRequestCardReflow(card);
      await testInfo.attach(`request-density-${view}-${language}`, {
        body: Buffer.from(JSON.stringify(density, null, 2)), contentType: 'application/json',
      });
      await attachCustomerScreenEvidence(page, testInfo, { screen: view === 'requests' ? '08' : '14',
        state: 'two-complete-summaries-in-workspace', roles: ['employee', 'conference_manager'], fullPage: false });
      const summary = card.locator('summary');
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(card.locator('details')).toHaveAttribute('open', '');
      await expect(card.locator('.request-business-details')).toBeVisible();
      for (const width of [390, 768, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(() => ({
          width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
          elements: [...document.querySelectorAll('main *')].filter((node) => node.getBoundingClientRect().right > innerWidth)
            .slice(0, 12).map((node) => ({ tag: node.tagName, className: node.className, right: node.getBoundingClientRect().right })),
        }));
        expect(overflow.scrollWidth, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.width);
        await expectRequestCardReflow(card);
        await expect(card.locator('.request-business-details dt').first()).toHaveCSS('word-break', 'normal');
        await attachCustomerScreenEvidence(page, testInfo, { screen: view === 'requests' ? '08' : '14',
          state: 'keyboard-expanded-details', roles: ['employee', 'conference_manager'], fullPage: false });
      }
      if (view === 'manager') {
        await page.locator('#managerSearch').fill('A'.repeat(160));
        await page.locator('#managerSearch').press('Enter');
        await expect(cards).toHaveCount(1);
        await expect(page.locator(`[data-production-request-id="${id}"] details`)).toHaveAttribute('open', '');
        await expect(page.locator('#managerSearch')).toBeFocused();
      }
      expect(fixture.writes).toHaveLength(0);
    });
  }
}

for (const language of ['de', 'en']) {
  for (const view of ['requests', 'manager']) {
    test(`CO-305: ${view} retains visible pending changes, critical notes and authorized actions in ${language}`, async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
      const fixture = await installProductionApplicationFixture(page, {
        roles: ['employee', 'conference_manager'], bookingChange: bookingChangeFixture(),
      });
      const source = confirmedV2RequestFixture();
      source.details.dietaryRequirements = 'Nut allergy';
      source.details.specialRequirements = 'Step-free access';
      fixture.requests().push(source);
      await page.goto(`${ORIGIN}/`);
      await page.locator(`[data-view="${view}"]`).click();
      const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
      await expect(card.locator('details.request-business-disclosure')).not.toHaveAttribute('open');
      await expect(card.locator('.request-card-summary [data-request-fact]')).toHaveCount(6);
      await expect(card.locator('.request-critical-note')).toHaveCount(2);
      await expect(card.locator('.request-critical-note').first()).toContainText('Nut allergy');
      await expect(card.locator('.request-critical-note').last()).toContainText('Step-free access');
      await expect(card.locator('.error-box')).toHaveCount(0);
      const approval = language === 'de' ? 'Änderung freigeben' : 'Approve change';
      const rejection = language === 'de' ? 'Änderung ablehnen' : 'Reject change';
      const change = language === 'de' ? 'Bestätigte Buchung ändern' : 'Change confirmed booking';
      await expect(card.getByRole('button', { name: change, exact: true })).toHaveCount(0);
      if (view === 'manager') {
        await expect(card.getByRole('heading', { name: language === 'de' ? 'Beantragte Änderung' : 'Requested change', exact: true })).toBeVisible();
        await expect(card.getByRole('button', { name: approval, exact: true })).toBeVisible();
        await expect(card.getByRole('button', { name: rejection, exact: true })).toBeVisible();
        await expect(card.locator('.request-summary-facts').nth(1).locator('[data-request-fact="status"] dd'))
          .toHaveText(language === 'de' ? 'Freigabe ausstehend' : 'Approval pending');
        await expect(card.locator('.request-summary-facts').nth(1).locator('[data-request-fact="participants"] dd > span'))
          .toHaveText(language === 'de' ? '3 Teilnehmende' : '3 participants');
        await expect(card.locator('.request-summary-facts').nth(1).locator('.request-participant-breakdown'))
          .toHaveText(language === 'de' ? 'Intern: 3 · Extern: 0' : 'Internal: 3 · External: 0');
      } else {
        await expect(card.locator('.info-box')).toHaveText(language === 'de' ? 'Freigabe ausstehend' : 'Approval pending');
        await expect(card.getByRole('button', { name: approval, exact: true })).toHaveCount(0);
        await expect(card.getByRole('button', { name: rejection, exact: true })).toHaveCount(0);
      }
      for (const width of [390, 768, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        await expectRequestCardReflow(card);
        await expect(card.locator('.request-critical-note').first()).toBeVisible();
        await expect(card.locator('.request-critical-note').last()).toBeVisible();
      }
      if (view === 'manager') {
        await card.getByRole('button', { name: language === 'de' ? 'Anfrage stornieren' : 'Cancel request', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.locator('[data-request-fact="status"] dd'))
          .toHaveText(language === 'de' ? 'Bestätigt' : 'Confirmed');
        await expect(dialog.locator('[data-request-fact="participants"] dd > span'))
          .toHaveText(language === 'de' ? '2 Teilnehmende' : '2 participants');
        await expect(dialog.locator('.request-participant-breakdown'))
          .toHaveText(language === 'de' ? 'Intern: 2 · Extern: 0' : 'Internal: 2 · External: 0');
        const dismiss = dialog.getByRole('button', { name: language === 'de' ? 'Anfrage beibehalten' : 'Keep request', exact: true });
        await expect(dismiss).toBeFocused();
        await dismiss.click();
        await expect(dialog).toHaveCount(0);
      }
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.decisionWrites).toHaveLength(0);
    });
  }
}

async function lockProductionApplication(page) {
  await page.evaluate(async () => {
    const channel = new BroadcastChannel('conference-manager-customer-session-lock-v1');
    channel.postMessage({ type: 'lock' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    channel.close();
  });
  await expect(page.locator('html')).toHaveAttribute('data-session-locked', 'true');
  await expect(page.locator('dialog[data-inactivity-lock="true"]')).toBeVisible();
}

test('EMP-01 EMP-02 EMP-03 EMP-06 EMP-07: Employee production flow uses server catalog and CSRF-protected request persistence', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  const requestUrls = [];
  page.on('request', (request) => requestUrls.push(request.url()));
  const requestDate = futureDate();
  await page.goto(`${ORIGIN}/`);

  await expect(page.locator('[data-view="manager"]')).toHaveCount(0);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(0);
  await page.locator('[data-view="employee"]').click();
  await expect(page.locator('#viewTitle')).toBeFocused();
  await expect(page.locator('[data-step-panel]')).toHaveCount(6);
  await expect(page.locator('[data-step-panel]:visible')).toHaveCount(1);
  await expect(page.locator('.participant-total strong')).toHaveText('1');
  await expect(page.getByText('settings.catalogue.title')).toHaveCount(0);
  await openEmployeeRoomStep(page, {
    date: requestDate, internal: '2', external: '1',
  });
  await expect(page.getByText('Kapazität passend')).toBeVisible();
  await expect(page.getByText('Dieses Raumbild ist nicht verfügbar.', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Ausstattung: Display, Whiteboard')).toBeVisible();
  const roomPreviewTrigger = page.getByRole('button', { name: 'Raumbilder anzeigen' });
  await roomPreviewTrigger.click();
  const previewDialog = page.getByRole('dialog', { name: 'Raumbilder · Room A' });
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog).toContainText('Tageslicht und variable Bestuhlung · <b>Nur Text</b>');
  await expect(previewDialog.locator('b')).toHaveCount(0);
  await expect(previewDialog.getByRole('img')).toHaveCount(0);
  await expect(previewDialog).toContainText(
    'Ältere Referenzen müssen erneut hochgeladen werden.',
  );
  await expect(previewDialog).not.toContainText('floorplan-room-a');
  await expect(previewDialog).not.toContainText('room-a-front');
  await previewDialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(roomPreviewTrigger).toBeFocused();
  expect(requestUrls.some((url) => url.includes('floorplan-room-a') || url.includes('room-a-front'))).toBe(false);
  await expect(page.getByText('Verfügbar', { exact: true })).toHaveCount(0);
  const roomOption = page.getByRole('radio', { name: /Room A/ });
  await expect(roomOption).toBeVisible();
  await roomOption.check();
  await expect(page.getByRole('radio', { name: /Room A/ })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await expect(page.getByText('Der Raum ist im gewählten Zeitraum verfügbar.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();

  await page.getByRole('button', { name: 'Zurück', exact: true }).click();
  await page.locator('#productionEnd').fill('10:30');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  await expect(page.getByText('Prüfen Sie die Verfügbarkeit für den aktuell gewählten Raum und Zeitraum.')).toBeVisible();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();
  await advanceEmployeeToReview(page);
  await expect(page.getByRole('heading', { name: 'Anfrage prüfen' })).toBeVisible();
  await expect(page.locator('[data-step-panel="6"] .review-card')).toHaveCount(6);
  const review = page.locator('[data-step-panel="6"]');
  await expect(review.getByRole('heading', { name: 'Veranstaltung & Teilnehmende' })).toBeVisible();
  await expect(review.getByText('Customer workshop', { exact: true })).toBeVisible();
  await expect(review.getByRole('heading', { name: 'Services & buchbare Ausstattung' })).toBeVisible();
  await expect(review.getByRole('heading', { name: 'Preisübersicht' })).toBeVisible();
  await expect(review.getByRole('button', { name: /Veranstaltung & Teilnehmende ändern/ })).toBeVisible();
  const submit = page.getByRole('button', { name: 'Anfrage absenden' });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.locator('#toast')).toContainText('Anfrage wurde abgesendet.');
  const completion = page.locator('[data-ux-submission-success]');
  await expect(completion).toBeFocused();
  await expect(completion.getByText('Anfrage erfolgreich gesendet', { exact: true })).toBeVisible();
  await expect(completion).toContainText('Ihre Anfrage wird geprüft.');
  fixture.failNextRequestRead();
  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(page.locator('#toast')).toContainText('Die Produktionsdaten konnten nicht sicher geladen werden.');
  await expect(completion).toBeVisible();
  await completion.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();

  expect(fixture.availabilityChecks).toHaveLength(2);
  expect(fixture.availabilityChecks[1]).toEqual({
    path: '/api/v1/application/room-availability',
    csrf: CSRF_TOKEN,
    body: {
      roomId: 'room-a',
      startsAt: productionUtcInstant(requestDate, '09:00', 'Europe/Berlin'),
      endsAt: productionUtcInstant(requestDate, '10:30', 'Europe/Berlin'),
    },
  });
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.writes[0].csrf).toBe(CSRF_TOKEN);
  expect(fixture.writes[0].body).toMatchObject({
    roomId: 'room-a',
    internalParticipants: 2,
    externalParticipants: 1,
    catering: { participantCount: 3 },
  });
  expect(fixture.writes[0].body).not.toHaveProperty('tenantId');
  expect(fixture.writes[0].body).not.toHaveProperty('userId');
  expect(fixture.writes[0].body).not.toHaveProperty('status');

  await page.locator('[data-view="requests"]').click();
  await page.locator(`[data-production-request-id="${REQUEST_ID}"] summary`).click();
  await expect(page.getByText(`Anfrage ${REQUEST_ID}`)).toBeVisible();
  const cancelTrigger = page.getByRole('button', { name: 'Anfrage stornieren' });
  const writesBeforeCancellation = fixture.writes.length;
  await cancelTrigger.click();
  const cancelDialog = page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' });
  await expect(cancelDialog).toBeVisible();
  await expect(cancelDialog).toContainText('Die bisherigen Anfragedaten bleiben erhalten.');
  expect(fixture.writes).toHaveLength(writesBeforeCancellation);
  await cancelDialog.getByRole('button', { name: 'Anfrage beibehalten' }).click();
  await expect(cancelTrigger).toBeFocused();
  expect(fixture.writes).toHaveLength(writesBeforeCancellation);
  await cancelTrigger.click();
  await page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' })
    .getByRole('button', { name: 'Anfrage stornieren' }).click();
  await expect(page.locator('#toast')).toContainText('Anfrage wurde storniert.');
  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();
  expect(fixture.writes[1]).toMatchObject({
    csrf: CSRF_TOKEN,
    body: { transition: 'cancel' },
  });
});

test('API-01: Employee selects applicable Equipment by keyboard and persists the exact Request v3 contract', async ({ page }) => {
  const catalog = catalogPayload();
  const longDescription = 'Bildschirmtransportversicherungskonfigurationshinweis'.repeat(8);
  catalog.catalog.rooms.push({
    id: 'room-b', siteId: 'berlin', name: 'Room B', capacity: 20, active: true,
    price: { amountMinor: 0, currency: 'EUR' }, equipment: [],
    floorplanAssetId: null, mediaAssetIds: [],
  });
  catalog.catalog.equipment = [
    {
      id: 'alpha-long-copy',
      name: 'Mobiles Display',
      description: longDescription,
      active: true,
      order: 20,
      price: { amountMinor: 1250, currency: 'EUR' },
      siteIds: ['berlin'],
      roomIds: ['room-a'],
    },
    {
      id: 'room-b-only',
      name: 'Nur für Room B',
      description: null,
      active: true,
      order: 0,
      price: { amountMinor: 500, currency: 'EUR' },
      siteIds: ['berlin'],
      roomIds: ['room-b'],
    },
    {
      id: 'zulu-first',
      name: 'Priorisiertes Mikrofon',
      description: 'Für hybride Besprechungen',
      active: true,
      order: 1,
      price: { amountMinor: 2500, currency: 'EUR' },
      siteIds: ['berlin'],
      roomIds: ['room-a'],
    },
  ];
  const fixture = await installProductionApplicationFixture(page, { catalog });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();

  const serviceGroup = page.getByRole('group', { name: 'Services', exact: true });
  await expect(serviceGroup).toBeVisible();
  await expect(serviceGroup.getByText(
    'Für den gewählten Raum sind keine Optionen verfügbar.', { exact: true },
  )).toBeVisible();
  const equipmentGroup = page.getByRole('group', { name: 'Buchbare Ausstattung' });
  await expect(equipmentGroup).toBeVisible();
  await expect(equipmentGroup.getByRole('checkbox')).toHaveCount(2);
  expect(await equipmentGroup.getByRole('checkbox').evaluateAll(
    (controls) => controls.map((control) => control.value),
  )).toEqual(['zulu-first', 'alpha-long-copy']);
  await expect(equipmentGroup.locator('input[value="room-b-only"]')).toHaveCount(0);

  const longCopyCard = equipmentGroup.locator('.option-card').filter({ hasText: longDescription });
  await expect(longCopyCard).toHaveCount(1);
  await expect(longCopyCard).toHaveCSS('overflow-wrap', 'anywhere');
  expect(await longCopyCard.evaluate((card) => card.scrollWidth <= card.clientWidth)).toBe(true);

  const equipment = equipmentGroup.locator('input[value="zulu-first"]');
  const equipmentCard = equipment.locator('..');
  await expect(equipmentCard).toHaveClass(/\boption-card\b/);
  await expect(equipmentCard.locator('.price')).toContainText('pro Anfrage');
  await equipment.focus();
  await equipment.press('Space');
  await expect(equipment).toBeChecked();
  await expect(equipmentCard).toHaveClass(/\bselected\b/);
  for (let step = 4; step <= 6; step += 1) {
    await page.getByRole('button', { name: 'Weiter' }).click();
  }

  const review = page.locator('[data-step-panel="6"]');
  await expect(review.getByRole('heading', { name: 'Buchbare Ausstattung' })).toBeVisible();
  await expect(review.getByText('Priorisiertes Mikrofon', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('[data-ux-submission-success]')).toBeFocused();

  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.requestEnvelopes[0]).toMatchObject({
    schemaVersion: 3,
    request: {
      equipmentIds: ['zulu-first'],
      serviceIds: [],
    },
  });
  expect(fixture.requestEnvelopes[0].request).not.toHaveProperty('totalMinor');
  expect(fixture.requestEnvelopes[0].request).not.toHaveProperty('tenantId');
  await page.locator('[data-ux-submission-success]').getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator(
    '[data-production-request-id] dt:has-text("Buchbare Ausstattung") + dd',
  )).toHaveText('Priorisiertes Mikrofon');
});

test('EMP-05 EMP-07: Catering cards and complete review retain package, quantities, allocations, and reflow', async ({ page }, testInfo) => {
  const catalog = catalogPayload();
  const longDescription = 'Veranstaltungsbewirtungskonfigurationshinweis'.repeat(8);
  catalog.catalog.rooms[0].price = { amountMinor: 2_500, currency: 'EUR' };
  catalog.catalog.services = [{
    id: 'service-host', name: 'Service host', description: 'Support during the meeting',
    active: true, order: 1, price: { amountMinor: 1_000, currency: 'EUR' },
    siteIds: [], roomIds: [],
  }];
  catalog.catalog.equipment = [{
    id: 'portable-display', name: 'Portable display', description: 'Large presentation screen',
    active: true, order: 1, price: { amountMinor: 1_250, currency: 'EUR' },
    siteIds: [], roomIds: [],
  }];
  catalog.catalog.cateringItems = [
    {
      id: 'cake', name: 'Cake', description: longDescription, active: true, order: 2,
      price: { amountMinor: 300, currency: 'EUR' }, siteIds: [], roomIds: [],
    },
    {
      id: 'coffee', name: 'Coffee', description: 'Freshly brewed', active: true, order: 1,
      price: { amountMinor: 200, currency: 'EUR' }, siteIds: [], roomIds: [],
    },
  ];
  catalog.catalog.cateringPackages = [{
    id: 'workshop-package', name: 'Workshop package', description: longDescription,
    active: true, order: 1, price: { amountMinor: 0, currency: 'EUR' },
    siteIds: [], roomIds: [], itemIds: ['coffee'],
    variants: [{
      id: 'standard', name: 'Standard', description: 'For focused workshops',
      active: true, order: 1, price: { amountMinor: 500, currency: 'EUR' },
    }],
  }];
  catalog.catalog.costCenters = [{
    id: 'operations', code: '471100', name: 'Operations', group: null,
  }];
  await installProductionApplicationFixture(page, { catalog, allocationRequired: true });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page, {
    title: 'Catering review', internal: '2', external: '1',
  });
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();

  await page.getByRole('checkbox', { name: /Service host/ }).check();
  await page.getByRole('checkbox', { name: /Portable display/ }).check();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '04', state: 'selected-service-and-equipment', roles: ['employee'] });
  await page.getByRole('button', { name: 'Weiter' }).click();

  const packageGroup = page.getByRole('group', { name: 'Catering-Pakete und Varianten' });
  const itemGroup = page.getByRole('group', { name: 'Einzeloptionen' });
  const packageChoice = packageGroup.getByRole('radio', { name: 'Workshop package · Standard' });
  await expect(page.getByRole('heading', { name: 'Bewirtung', exact: true })).toBeFocused();
  await page.locator('[data-catering-options] > summary').click();
  await packageChoice.focus();
  await packageChoice.press('Space');
  await expect(packageChoice).toBeFocused();
  await expect(packageChoice).toBeChecked();
  await expect(packageChoice.locator('..')).toHaveClass(/\bselected\b/);
  await expect(packageChoice.locator('..')).toHaveCSS('outline-style', 'solid');
  const noPackageChoice = packageGroup.getByRole('radio', { name: 'Kein Catering-Paket' });
  await packageGroup.getByText(
    'Sie können Einzeloptionen wählen oder ohne Catering fortfahren.', { exact: true },
  ).click();
  await expect(noPackageChoice).toBeChecked();
  await expect(noPackageChoice).toBeFocused();
  await packageGroup.getByText('For focused workshops', { exact: true }).click();
  await expect(packageChoice).toBeChecked();
  await expect(packageChoice).toBeFocused();
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('3');
  await itemGroup.getByLabel('Menge für Coffee').fill('3');
  await itemGroup.getByLabel('Menge für Cake').fill('2');
  await page.locator('#productionDietary').fill('Vegetarian');
  await expect(packageGroup.getByText('Enthalten: Coffee', { exact: true })).toBeVisible();
  await expect(packageGroup.locator('.price')).toContainText('5,00');
  await expect(itemGroup.locator('.price').first()).toContainText('je Einheit');
  await expect(page.locator('[data-step-panel="4"] img')).toHaveCount(0);
  await attachCustomerScreenEvidence(page, testInfo, { screen: '05', state: 'selected-package-items-and-quantities', roles: ['employee'] });

  await page.setViewportSize({ width: 640, height: 900 });
  const longCopyCards = page.locator('[data-step-panel="4"] .option-card').filter({ hasText: longDescription });
  await expect(longCopyCards).toHaveCount(2);
  expect(await longCopyCards.evaluateAll((cards) => cards.every(
    (card) => card.scrollWidth <= card.clientWidth,
  ))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth
    <= document.documentElement.clientWidth)).toBe(true);

  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.locator('#productionAllocationPercent-0')).toHaveValue('100');
  const costPreview = page.locator('[data-cost-preview]');
  await expect(costPreview.getByRole('heading', { name: 'Preisübersicht' })).toBeVisible();
  await expect(costPreview.locator('dd').last()).toHaveText(/68,50\s*€/);
  const costValues = await costPreview.locator('dd').allTextContents();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '06', state: 'allocation-and-authoritative-cost-preview', roles: ['employee'] });
  await page.getByRole('button', { name: 'Weiter' }).click();

  const review = page.locator('[data-step-panel="6"]');
  await expect(review.locator('[data-review-section="price"] dd')).toHaveText(costValues);
  await expect(review.getByText('Intern')).toBeVisible();
  await expect(review.getByText('Extern')).toBeVisible();
  await expect(review.getByText('Service host', { exact: true })).toBeVisible();
  await expect(review.getByText('Portable display', { exact: true })).toBeVisible();
  await expect(review.getByText('Workshop package · Standard', { exact: true })).toBeVisible();
  await expect(review.locator('dd').filter({ hasText: 'Coffee × 3 · im Paket enthalten' }))
    .toContainText('Cake × 2');
  await expect(review.getByText('Vegetarian', { exact: true })).toBeVisible();
  await expect(review.getByText(/471100 · Operations: 100/)).toBeVisible();
  await expect(review.getByText(/68,50\s*€/)).toBeVisible();
  await expect(review.getByRole('button', { name: 'Catering-Details ändern' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Preisübersicht ändern' })).toBeVisible();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '07', state: 'complete-rich-request-review', roles: ['employee'] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth
    <= document.documentElement.clientWidth)).toBe(true);

  await review.getByRole('button', { name: 'Catering-Details ändern' }).click();
  await expect(page.getByRole('heading', { name: 'Bewirtung' })).toBeFocused();
  await expect(packageChoice).toBeChecked();
  await expect(itemGroup.getByLabel('Menge für Cake')).toHaveValue('2');
  await itemGroup.getByLabel('Menge für Cake').fill('3');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(costPreview.locator('dd').last()).toHaveText(/71,50\s*€/);
  await expect(page.locator('#productionAllocationPercent-0')).toHaveValue('100');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(review.locator('[data-review-section="price"] dd').last()).toHaveText(/71,50\s*€/);
});

for (const language of ['de', 'en']) {
  for (const allocationRequired of [false, true]) {
    test(`CO-298: ${language} ${allocationRequired ? 'required' : 'optional'} allocation follows policy and retains the cost preview`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const catalog = catalogPayload();
      catalog.catalog.rooms[0].price = { amountMinor: 2500, currency: 'EUR' };
      catalog.catalog.costCenters = [{ id: 'operations', code: '471100', name: 'Operations', group: null }];
      const fixture = await installProductionApplicationFixture(page, { catalog, allocationRequired });
      await page.goto(`${ORIGIN}/`);
      await page.locator('[data-view="employee"]').click();
      await fillEmployeeSchedule(page);
      const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
      await next.click();
      await page.getByRole('radio', { name: /Room A/ }).check();
      await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability' }).click();
      for (let step = 2; step < 5; step += 1) await next.click();
      const cost = page.locator('[data-step-panel="5"]');
      const hint = language === 'de'
        ? (allocationRequired ? 'Kostenaufteilung erforderlich.' : 'Kostenaufteilung optional.')
        : (allocationRequired ? 'Cost allocation is required.' : 'Cost allocation is optional.');
      await expect(cost).toContainText(hint);
      await expect(cost.locator('[data-cost-preview] dd').last()).toHaveText(language === 'de' ? /25,00\s*€/ : /€25\.00/);
      const remove = cost.getByRole('button', { name: language === 'de' ? 'Löschen' : 'Delete', exact: true });
      if (allocationRequired) await remove.click();
      await expect(cost.locator('select')).toHaveCount(0);
      await next.click();
      if (allocationRequired) {
        await expect(cost).toBeVisible();
        await expect(page.locator('#productionEmployeeStatus')).not.toBeEmpty();
      } else {
        await expect(page.locator('[data-step-panel="6"]')).toBeVisible();
        await page.getByRole('button', { name: language === 'de' ? 'Zurück' : 'Back', exact: true }).click();
      }
      await cost.getByRole('button', { name: language === 'de' ? 'Kostenstelle hinzufügen' : 'Add cost center' }).click();
      const percent = page.locator('#productionAllocationPercent-0');
      for (const invalid of ['0', '50', '101']) {
        await percent.fill(invalid);
        await next.click();
        await expect(cost).toBeVisible();
        await expect(page.locator('[data-step-panel="6"]')).toBeHidden();
        expect(fixture.requestEnvelopes).toHaveLength(0);
      }
      await percent.fill('100');
      await next.click();
      const review = page.locator('[data-step-panel="6"]');
      await expect(review).toBeVisible();
      await expect(review.locator('[data-review-section="allocations"]')).toContainText('471100 · Operations: 100');
      expect(fixture.requestEnvelopes).toHaveLength(0);
    });
  }
}

for (const language of ['de', 'en']) {
  test(`CO-298: ${language} unavailable combined price remains explicit in costs and review`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    catalog.catalog.rooms[0].price = { amountMinor: 2500, currency: 'EUR' };
    catalog.catalog.services = [{
      id: 'service-host', name: 'Service host', description: 'Meeting support',
      active: true, order: 1, price: { amountMinor: 1000, currency: 'USD' }, siteIds: [], roomIds: [],
    }];
    const fixture = await installProductionApplicationFixture(page, { catalog });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
    await next.click();
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability' }).click();
    await next.click();
    await page.getByRole('checkbox', { name: /Service host/ }).check();
    await next.click();
    await next.click();
    const preview = page.locator('[data-cost-preview] dd');
    await expect(preview).toHaveCount(1);
    await expect(preview).toContainText(language === 'de' ? 'keine Preisvorschau verfügbar' : 'unavailable');
    const unavailable = await preview.textContent();
    await next.click();
    await expect(page.locator('[data-review-section="price"] dd')).toHaveText(unavailable);
    expect(fixture.requestEnvelopes).toHaveLength(0);
  });
}

test('Catering participant default follows the attendee total until explicitly edited and preserves zero on restore', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page, { internal: '2', external: '1' });
  const openCatering = async () => {
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
    await page.getByRole('button', { name: 'Weiter' }).click();
    await page.getByRole('button', { name: 'Weiter' }).click();
    await expect(page.locator('[data-step-panel="4"]')).toBeVisible();
  };
  const changeInternalParticipants = async (count) => {
    await page.getByRole('button', { name: 'Zurück', exact: true }).click();
    await page.getByRole('button', { name: 'Zurück', exact: true }).click();
    await page.getByRole('button', { name: 'Zurück', exact: true }).click();
    await expect(page.locator('[data-step-panel="1"]')).toBeVisible();
    await page.locator('#productionInternal').fill(count);
    await page.getByRole('button', { name: 'Weiter' }).click();
    await openCatering();
  };
  await openCatering();
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('3');
  await changeInternalParticipants('4');
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('5');
  await page.locator('#productionCateringParticipants').fill('0');
  await changeInternalParticipants('3');
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('0');
  await page.reload();
  await page.locator('[data-view="employee"]').click();
  await expect(page.locator('[data-step-panel="4"]')).toBeVisible();
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('0');
  await changeInternalParticipants('2');
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('0');
});

test('EMP-09: scoped session draft resumes the exact active wizard step and state after reload', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.cateringItems = [{
    id: 'coffee', name: 'Coffee', description: null, active: true, order: 1,
    price: { amountMinor: 200, currency: 'EUR' }, siteIds: [], roomIds: [],
  }];
  await installProductionApplicationFixture(page, { catalog });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page, { title: 'Resume me', internal: '2' });
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('heading', { name: 'Bewirtung', exact: true })).toBeFocused();
  await page.locator('#productionCateringParticipants').fill('2');
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('2');
  await page.locator('[data-catering-options] > summary').click();
  await page.getByLabel('Menge für Coffee').fill('2');

  await expect.poll(() => page.evaluate(() => JSON.parse(
    sessionStorage.getItem('conference_server_request_draft_v1'),
  ))).toMatchObject({
    schemaVersion: 5,
    tenantId: TENANT_ID,
    userId: USER_ID,
    expiresAt: '2099-09-24T12:00:00.000Z',
    createdAt: expect.any(String),
    draft: {
      activeStep: 4,
      title: 'Resume me',
      cateringParticipants: '2',
      itemQuantities: { coffee: '2' },
    },
  });

  await page.reload();
  await page.locator('[data-view="employee"]').click();
  await expect(page.locator('#toast')).toContainText('Entwurf wiederhergestellt.');
  await expect(page.locator('[data-step-panel="4"]')).toBeVisible();
  await expect(page.locator('[data-step-panel]:visible')).toHaveCount(1);
  await expect(page.locator('.step[aria-current="step"]')).toContainText('4. Bewirtung');
  await expect(page.locator('#productionTitle')).toHaveValue('Resume me');
  await expect(page.locator('#productionCateringParticipants')).toHaveValue('2');
  await expect(page.getByLabel('Menge für Coffee')).toHaveValue('2');
});

test('Request lifecycle: first content edit survives navigation and reload; only confirmed discard terminates it', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  expect(fixture.workflowWrites).toEqual([]);
  await page.locator('#productionTitle').fill('Retained draft');
  await expect.poll(() => fixture.workflowWrites.length).toBe(1);
  expect(fixture.workflowWrites[0]).toMatchObject({ operation: 'start', csrf: CSRF_TOKEN, body: {} });
  expect(fixture.workflowWrites[0].key).toMatch(/^[0-9a-f-]{36}$/);
  await expect.poll(() => page.evaluate(() => JSON.parse(
    sessionStorage.getItem('conference_server_request_draft_v1'),
  )?.workflow?.workflowId)).toBe(REQUEST_ID);
  await page.locator('[data-view="requests"]').click();
  await page.locator('[data-view="employee"]').click();
  await expect(page.locator('#productionTitle')).toHaveValue('Retained draft');
  await page.reload();
  await page.locator('[data-view="employee"]').click();
  await expect(page.locator('#productionTitle')).toHaveValue('Retained draft');
  expect(fixture.workflowWrites).toHaveLength(1);
  const discard = page.getByRole('button', { name: 'Entwurf verwerfen', exact: true });
  await discard.click();
  let dialog = page.getByRole('dialog', { name: 'Entwurf verwerfen?' });
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(discard).toBeFocused();
  await expect(page.locator('#productionTitle')).toHaveValue('Retained draft');
  expect(fixture.workflowWrites).toHaveLength(1);
  await discard.click();
  dialog = page.getByRole('dialog', { name: 'Entwurf verwerfen?' });
  await dialog.getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await expect(page.locator('#productionTitle')).toHaveValue('');
  await expect(page.locator('#productionTitle')).toBeFocused();
  expect(fixture.workflowWrites.map(({ operation }) => operation)).toEqual(['start', 'abandon']);
  expect(fixture.workflowWrites[1]).toEqual({ operation: 'abandon', id: REQUEST_ID, csrf: CSRF_TOKEN, body: {} });
  expect(await page.evaluate(() => sessionStorage.getItem('conference_server_request_draft_v1'))).toBeNull();
});

test('Request lifecycle: submission binds the reserved server ID and creates no abandonment', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('[data-ux-submission-success]')).toBeVisible();
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.requestEnvelopes[0].workflowId).toBe(REQUEST_ID);
  expect(fixture.workflowWrites.map(({ operation }) => operation)).toEqual(['start']);
  expect(fixture.requests()[0].id).toBe(REQUEST_ID);
});

test('Request lifecycle: delayed starts reuse the stored key without overwriting a newer editor', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { holdWorkflowStart: true });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await page.locator('#productionTitle').fill('First editor');
  await expect.poll(() => fixture.workflowWrites.length).toBe(1);
  await page.locator('[data-view="requests"]').click();
  await page.locator('[data-view="employee"]').click();
  await page.locator('#productionTitle').fill('Newer editor');
  await expect.poll(() => fixture.workflowWrites.length).toBe(2);
  expect(fixture.workflowWrites[0].key).toBe(fixture.workflowWrites[1].key);
  fixture.releaseWorkflowStart();
  await expect.poll(() => page.evaluate(() => JSON.parse(
    sessionStorage.getItem('conference_server_request_draft_v1'),
  )?.workflow?.workflowId)).toBe(REQUEST_ID);
  await expect(page.locator('#productionTitle')).toHaveValue('Newer editor');
  expect(await page.evaluate(() => JSON.parse(
    sessionStorage.getItem('conference_server_request_draft_v1'),
  )?.draft?.title)).toBe('Newer editor');
  expect(fixture.workflowWrites.some(({ operation }) => operation === 'abandon')).toBe(false);
});

test('Request lifecycle: a lost submission response permits local discard without abandoning the committed Request', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { loseCreatedResponse: true });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('.error-box')).toBeVisible();
  expect(fixture.requests()[0]).toMatchObject({ id: REQUEST_ID, status: 'Submitted' });
  await page.getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await page.getByRole('dialog', { name: 'Entwurf verwerfen?' })
    .getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await expect(page.locator('#productionTitle')).toHaveValue('');
  await expect(page.locator('#productionTitle')).toBeFocused();
  expect(fixture.requests()[0]).toMatchObject({ id: REQUEST_ID, status: 'Submitted' });
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.workflowWrites.map(({ operation }) => operation)).toEqual(['start', 'abandon', 'start']);
  expect(fixture.workflowWrites[0].key).toBe(fixture.workflowWrites[2].key);
  expect(await page.evaluate(() => sessionStorage.getItem('conference_server_request_draft_v1'))).toBeNull();
});

test('Request lifecycle: revoked authority invalidates the editor before submission', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { workflowStartError: 403 });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await page.locator('#productionTitle').fill('Must not submit');
  await expect(page.locator('#productionTitle')).toHaveCount(0);
  expect(fixture.workflowWrites).toHaveLength(1);
  expect(fixture.requestEnvelopes).toEqual([]);
  expect(fixture.workflowWrites.some(({ operation }) => operation === 'abandon')).toBe(false);
});

test('Request lifecycle: confirmed discard of an untouched form invents no start or abandonment', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await page.getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await page.getByRole('dialog', { name: 'Entwurf verwerfen?' })
    .getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await expect(page.locator('#productionTitle')).toBeFocused();
  expect(fixture.workflowWrites).toEqual([]);
});

test('EMP-03: Room preview exposes explicit empty and fail-closed catalog-error states', async ({ page }) => {
  const emptyCatalog = catalogPayload();
  emptyCatalog.catalog.rooms[0].floorplanAssetId = null;
  emptyCatalog.catalog.rooms[0].mediaAssetIds = [];
  await installProductionApplicationFixture(page, { catalog: emptyCatalog });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await expect(page.getByText(
    'Für diesen Raum sind keine Bilder oder Grundrisse hinterlegt.',
  )).toBeVisible();
  await page.getByRole('button', { name: 'Raumbilder anzeigen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Raumbilder · Room A' });
  await expect(dialog.getByText(
    'Für diesen Raum sind keine Bilder oder Grundrisse hinterlegt.',
  )).toBeVisible();
  await expect(dialog.getByRole('img')).toHaveCount(0);
});

test('EMP-03: managed Room images load from same-origin API and keep dialog focus', async ({ page }) => {
  const id = '11111111-1111-4111-8111-111111111111';
  const catalog = catalogPayload();
  catalog.catalog.rooms[0].floorplanAssetId = id;
  catalog.catalog.rooms[0].mediaAssetIds = [id];
  await installProductionApplicationFixture(page, { catalog });
  const imageRequests = [];
  await page.route(`**/api/v1/tenant/rooms/room-a/media/${id}`, async (route) => {
    imageRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'image/webp',
      headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
      body: Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAADwAQCdASoCAAMAAUAmJaACdLoB+AAETAAA/uLgv996A3k//72C+9APegH9fAAA', 'base64'),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  const preview = page.getByRole('button', { name: 'Raumbilder anzeigen' });
  const thumbnail = page.locator('img.room-floorplan-preview');
  await expect.poll(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth)).toBe(2);
  const original = await thumbnail.elementHandle();
  const reads = imageRequests.length;
  const room = page.getByRole('radio', { name: /Room A/ });
  await room.focus();
  await room.press('Space');
  await expect(room).toBeChecked();
  await expect(room).toBeFocused();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await expect(page.locator('[data-room-availability-state="available"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();
  expect(await thumbnail.evaluate((image, first) => image === first && image.naturalWidth === 2, original)).toBe(true);
  expect(imageRequests).toHaveLength(reads);
  await original.dispose();
  await preview.click();
  const dialog = page.getByRole('dialog', { name: 'Raumbilder · Room A' });
  const floorplan = dialog.getByRole('img', { name: 'Grundriss des Raums Room A' });
  await expect(floorplan).toBeVisible();
  await expect.poll(() => floorplan.evaluate((image) => image.complete && image.naturalWidth)).toBe(2);
  await expect(dialog.getByText('Bild wird geladen …')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(preview).toBeFocused();
  expect(imageRequests.length).toBeGreaterThan(0);
  expect(imageRequests.every((url) => url.startsWith(`${ORIGIN}/api/v1/tenant/rooms/room-a/media/`))).toBe(true);
});

test('EMP-03: remote Room asset references fail the complete catalog projection closed', async ({ page }) => {
  const invalidCatalog = catalogPayload();
  invalidCatalog.catalog.rooms[0].floorplanAssetId = 'https://attacker.invalid/room.png';
  await installProductionApplicationFixture(page, { catalog: invalidCatalog });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('#viewTitle')).toHaveText('Sichere Anmeldung nicht verfügbar');
  await expect(page.locator('[data-view="employee"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Raumbilder anzeigen' })).toHaveCount(0);
});

test('EMP-13: session lock closes cancellation confirmation without a transition write', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.replaceRequests([confirmedRequestFixture()]);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Anfrage stornieren' }).click();
  await expect(page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' })).toBeVisible();
  expect(fixture.writes).toHaveLength(0);

  await lockProductionApplication(page);
  await expect(page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' })).toHaveCount(0);
  expect(fixture.writes).toHaveLength(0);
});

test('EMP-03 EMP-04: English asset placeholders, Service, and Equipment states are explicit', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.equipment = [{
    id: 'portable-display',
    name: 'Portable display',
    description: 'Large presentation screen',
    active: true,
    order: 1,
    price: { amountMinor: 2500, currency: 'EUR' },
    siteIds: ['berlin'],
    roomIds: ['room-a'],
  }];
  await page.addInitScript(() => {
    window.localStorage.setItem('conference_language_v1', 'en');
  });
  await installProductionApplicationFixture(page, { catalog });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.locator('[data-view="employee"]').click();
  await fillEmployeeSchedule(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('.room-asset-empty:visible').filter({ hasText: 'This room image is unavailable.' })).toBeVisible();
  const assetAvailabilityTrigger = page.getByRole('button', { name: 'Show room images' });
  await assetAvailabilityTrigger.click();
  const assetAvailabilityDialog = page.getByRole('dialog', { name: 'Room images · Room A' });
  await expect(assetAvailabilityDialog.getByRole('img')).toHaveCount(0);
  await expect(assetAvailabilityDialog).toContainText(
    'Older references must be uploaded again.',
  );
  await assetAvailabilityDialog.getByRole('button', { name: 'Close' }).click();
  await expect(assetAvailabilityTrigger).toBeFocused();
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Check room availability' }).click();
  await page.getByRole('button', { name: 'Next' }).click();

  const serviceGroup = page.getByRole('group', { name: 'Services' });
  await expect(serviceGroup.getByText(
    'No options are available for the selected room.', { exact: true },
  )).toBeVisible();
  const equipmentGroup = page.getByRole('group', { name: 'Bookable equipment' });
  await expect(equipmentGroup.getByRole('checkbox', { name: /Portable display/ })).toBeVisible();
  await expect(equipmentGroup.locator('.price')).toContainText('per request');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('[data-catering-options] > summary').click();
  const packageGroup = page.getByRole('group', { name: 'Catering packages and variants' });
  await expect(packageGroup.getByRole('radio', { name: 'No catering package' })).toBeChecked();
  await expect(packageGroup.getByText(
    'No catering packages are available for the selected room.', { exact: true },
  )).toBeVisible();
  await expect(page.getByRole('group', { name: 'Individual items' }).getByText(
    'No individual items', { exact: true },
  )).toBeVisible();
});

test('EMP-08: first post-submit list failure retains completion and restores focus to the error', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  fixture.failNextRequestRead();
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();

  const completion = page.locator('[data-ux-submission-success]');
  const loadError = page.getByText('Die Produktionsdaten konnten nicht sicher geladen werden.', { exact: true });
  await expect(completion).toBeFocused();
  await expect(loadError).toBeVisible();
  await completion.getByRole('button', { name: 'Schließen' }).click();
  await expect(loadError).toBeFocused();
  expect(fixture.writes).toHaveLength(1);
});

for (const [locale, refreshLabel, calendarLabel] of [
  ['de', 'Aktualisieren', 'Kalender'], ['en', 'Refresh', 'Calendar'],
]) {
  for (const display of ['empty', 'list', 'calendar']) {
    test(`CO-310: ${locale} ${display} refresh retains keyboard focus after replacement`, async ({ page }) => {
      await page.addInitScript((language) => {
        window.localStorage.setItem('conference_language_v1', language);
      }, locale);
      const fixture = await installProductionApplicationFixture(page, {
        roles: ['employee', 'tenant_admin'],
      });
      if (display !== 'empty') fixture.replaceRequests([confirmedRequestFixture()]);
      await page.setViewportSize({ width: locale === 'de' ? 390 : 1366, height: 900 });
      await page.goto(`${ORIGIN}/`);
      await page.locator('[data-view="requests"]').press('Enter');
      const refresh = page.getByRole('button', { name: refreshLabel, exact: true });
      await expect(refresh).toBeVisible();
      if (display === 'calendar') {
        await page.getByRole('button', { name: calendarLabel, exact: true }).press('Enter');
      }
      const oldControl = await refresh.elementHandle();
      const release = fixture.holdNextRequestRead();
      const reads = fixture.requestListReads.length;
      await refresh.press('Enter');
      await expect.poll(() => fixture.requestListReads.length).toBe(reads + 1);
      await expect(refresh).toBeFocused();
      release();
      await expect.poll(() => oldControl.evaluate(control => control.isConnected)).toBe(false);
      await expect(refresh).toBeFocused();
      if (display === 'calendar') {
        await expect(page.getByRole('button', { name: calendarLabel, exact: true }))
          .toHaveAttribute('aria-pressed', 'true');
      }
      expect(fixture.writes).toHaveLength(0);
    });
  }
}

test('CO-310: delayed refresh does not take focus from another control', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.replaceRequests([confirmedRequestFixture()]);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').press('Enter');
  const refresh = page.getByRole('button', { name: 'Aktualisieren', exact: true });
  await expect(refresh).toBeVisible();
  const oldControl = await refresh.elementHandle();
  const release = fixture.holdNextRequestRead();
  const reads = fixture.requestListReads.length;
  await refresh.press('Enter');
  await expect.poll(() => fixture.requestListReads.length).toBe(reads + 1);
  const navigation = page.locator('[data-view="welcome"]');
  await navigation.focus();
  release();
  await expect.poll(() => oldControl.evaluate(control => control.isConnected)).toBe(false);
  await expect(navigation).toBeFocused();
  expect(fixture.writes).toHaveLength(0);
});

test('CO-310: failed refresh keeps the existing focused control and projection', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.replaceRequests([confirmedRequestFixture()]);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').press('Enter');
  const refresh = page.getByRole('button', { name: 'Aktualisieren', exact: true });
  await expect(refresh).toBeVisible();
  fixture.failNextRequestRead(503);
  await refresh.press('Enter');
  await expect(page.locator('#toast')).toContainText('Die Produktionsdaten konnten nicht sicher geladen werden.');
  await expect(refresh).toBeFocused();
  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeVisible();
  expect(fixture.writes).toHaveLength(0);
});

test('CO-310: a refresh settling after navigation cannot restore focus to the old view', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.replaceRequests([confirmedRequestFixture()]);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').press('Enter');
  const refresh = page.getByRole('button', { name: 'Aktualisieren', exact: true });
  await expect(refresh).toBeVisible();
  const release = fixture.holdNextRequestRead();
  const reads = fixture.requestListReads.length;
  await refresh.press('Enter');
  await expect.poll(() => fixture.requestListReads.length).toBe(reads + 1);
  await page.locator('[data-view="welcome"]').press('Enter');
  await expect(page.locator('#viewTitle')).toBeFocused();
  const response = page.waitForResponse(value => new URL(value.url()).pathname === '/api/v1/application/requests');
  release();
  await response;
  await expect(page.locator('#welcomeHeading')).toBeVisible();
  await expect(page.locator('#viewTitle')).toBeFocused();
  await expect(refresh).toHaveCount(0);
  expect(fixture.writes).toHaveLength(0);
});

for (const status of [401, 403]) {
  test(`CO-310: refresh ${status} keeps authority-error focus instead of restoring the control`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page);
    fixture.replaceRequests([confirmedRequestFixture()]);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').press('Enter');
    const refresh = page.getByRole('button', { name: 'Aktualisieren', exact: true });
    await expect(refresh).toBeVisible();
    fixture.failNextRequestRead(status);
    await refresh.press('Enter');
    await expect(page.locator('[data-authority-invalid="true"]')).toBeFocused();
    await expect(refresh).toHaveCount(0);
    expect(fixture.writes).toHaveLength(0);
  });
}

test('EMP-08: completion dismissal during refresh restores focus after the new projection commits', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();

  const completion = page.locator('[data-ux-submission-success]');
  await expect(completion).toBeFocused();
  const releaseRefresh = fixture.holdNextRequestRead();
  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await completion.getByRole('button', { name: 'Schließen' }).click();
  releaseRefresh();

  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();
  expect(fixture.writes).toHaveLength(1);
});

test('EMP-08: completion dismissal during a failing refresh restores retained-card focus', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();

  const completion = page.locator('[data-ux-submission-success]');
  await expect(completion).toBeFocused();
  const releaseRefresh = fixture.holdNextFailingRequestRead();
  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await completion.getByRole('button', { name: 'Schließen' }).click();
  releaseRefresh();

  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();
  await expect(page.locator('#toast')).toContainText(
    'Die Produktionsdaten konnten nicht sicher geladen werden.',
  );
  expect(fixture.writes).toHaveLength(1);
});

test('EMP-02: Employee schedule keeps both participant counts required', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();

  const requestDate = futureDate();
  await page.locator('#productionTitle').fill('Pflichtfeldprüfung');
  await page.locator('#productionDate').fill(requestDate);
  await page.locator('#productionStart').fill('09:00');
  await expect(page.locator('#productionEndDate')).toHaveValue(requestDate);
  await page.locator('#productionEnd').fill('10:30');
  const externalParticipants = page.locator('#productionExternal');
  await externalParticipants.fill('');
  await page.getByRole('button', { name: 'Weiter' }).click();

  await expect(page.locator('[data-step-panel="1"]')).toBeVisible();
  await expect(externalParticipants).toHaveAttribute('aria-invalid', 'true');
  await expect(externalParticipants).toBeFocused();
});

test('EMP-11: Employee can navigate own server-backed Requests as a keyboard-safe mobile calendar', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  const sourceRequest = confirmedV2RequestFixture();
  fixture.requests().push(sourceRequest);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  const list = page.getByRole('button', { name: 'Liste', exact: true });
  const calendar = page.getByRole('button', { name: 'Kalender', exact: true });
  await expect(list).toHaveAttribute('aria-pressed', 'true');
  await calendar.click();
  await expect(calendar).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.calendar-table')).toBeVisible();
  await expect(page.locator(`[data-calendar-date="${sourceRequest.startsAt.slice(0, 10)}"] .calendar-event`))
    .toHaveCount(1);

  const monthCaption = await page.locator('.calendar-table caption').textContent();
  await page.getByRole('button', { name: 'Nächster Monat' }).click();
  await expect(page.locator('.calendar-table caption')).not.toHaveText(monthCaption);
  await page.getByRole('button', { name: 'Vorheriger Monat' }).click();
  await expect(page.locator('.calendar-table caption')).toHaveText(monthCaption);
  const event = page.locator(`[data-calendar-date="${sourceRequest.startsAt.slice(0, 10)}"] .calendar-event`);
  await event.focus();
  await event.press('Enter');

  await expect(list).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator(`[data-production-request-id="${sourceRequest.id}"]`)).toBeFocused();
  const reflow = await page.evaluate(() => {
    const describe = (element) => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          element: element.tagName.toLowerCase(),
          className: typeof element.className === 'string' ? element.className : '',
          id: element.id,
          left: Math.round(bounds.left),
          right: Math.round(bounds.right),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          display: style.display,
          position: style.position,
          overflowX: style.overflowX,
          outline: `${style.outlineWidth} ${style.outlineStyle} ${style.outlineOffset}`,
          boxShadow: style.boxShadow,
        };
    };
    const elements = [...document.querySelectorAll('body *')].map(describe);
    return {
      fits: document.documentElement.scrollWidth <= window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      root: [document.body, ...document.body.children].map(describe),
      active: describe(document.activeElement),
      edge: elements.filter(({ right }) => right >= window.innerWidth).slice(0, 20),
      intrinsicOverflow: elements
        .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
        .slice(0, 24),
      overflow: elements
      .filter(({ left, right }) => left < 0 || right > window.innerWidth)
      .slice(0, 12),
    };
  });
  expect(reflow.fits, JSON.stringify(reflow)).toBe(true);
});

test('EMP-12: Employee history is an accessible localized server timeline with focus return', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  const history = page.getByRole('button', { name: 'Verlauf' });
  await history.click();
  const dialog = page.getByRole('dialog', { name: 'Verlauf' });
  await expect(dialog.locator('.request-timeline li')).toHaveCount(1);
  await expect(dialog.getByText('Status geändert', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Version 1/)).toBeVisible();
  await expect(dialog.getByText('Status: Bestätigt', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();

  await expect(history).toBeFocused();
  expect(fixture.requestHistoryReads).toEqual([REQUEST_ID]);
});

test('Employee reconciles one held cancellation after cross-navigation from pre-cancel state', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { holdTransition: true });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Anfrage stornieren' }).click();
  await page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' })
    .getByRole('button', { name: 'Anfrage stornieren' }).click();
  await expect.poll(() => fixture.writes.length).toBe(1);

  await page.locator('[data-view="welcome"]').click();
  await page.locator('[data-view="requests"]').click();
  await expect(page.getByText('Status: Bestätigt')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toBeDisabled();
  expect(fixture.writes).toHaveLength(1);

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/transitions`
  ));
  fixture.releaseTransition();
  await response;

  await expect(page.locator('#toast')).toContainText('Anfrage wurde storniert.');
  await expect(page.getByText('Status: Storniert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toHaveCount(0);
  expect(fixture.writes).toEqual([{
    path: `/api/v1/requests/${REQUEST_ID}/transitions`,
    csrf: CSRF_TOKEN,
    body: { transition: 'cancel' },
    ifMatch: '"1"',
  }]);
});

test('Employee keeps one booking-change proposal in flight across a Requests refresh', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { holdBookingProposal: true });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();
  await expect.poll(() => fixture.writes.length).toBe(1);

  const refreshResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.request().method() === 'GET'
  ));
  await page.getByRole('button', { name: 'Aktualisieren' }).evaluate((control) => control.click());
  await refreshResponse;
  const replacementChange = page.getByRole('button', { name: 'Bestätigte Buchung ändern' });
  await expect(replacementChange).toBeDisabled();
  await replacementChange.evaluate((control) => control.click());
  await expect(page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' })).toHaveCount(1);
  expect(fixture.roomContextReads).toHaveLength(1);
  expect(fixture.writes).toHaveLength(1);

  const proposalResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/booking-change`
    && value.request().method() === 'POST'
  ));
  fixture.releaseBookingProposal();
  await proposalResponse;

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('Der Änderungsantrag wurde eingereicht.');
  await expect(page.getByText('Freigabe ausstehend')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toHaveCount(0);
  expect(fixture.bookingChange()).toMatchObject({ status: 'pending', internalParticipants: 3 });
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.writes[0]).toMatchObject({
    path: `/api/v1/requests/${REQUEST_ID}/booking-change`,
    csrf: CSRF_TOKEN,
    body: {
      schemaVersion: 2,
      expectedVersion: 1,
      request: { internalParticipants: 3 },
    },
  });
});

test('Employee keeps the current resubmission editor when a detached create load settles last', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  const detachedDraftTitle = 'Detached draft';
  const resubmission = {
    ...confirmedV2RequestFixture(),
    status: 'Change Requested',
    statusReason: 'Please revise the request.',
  };
  fixture.requests().push(resubmission);
  await page.goto(`${ORIGIN}/`);

  await page.locator('#mainContent').getByRole('button', { name: 'Neue Konferenz anfragen' }).click();
  const title = page.locator('#productionTitle');
  await title.fill(detachedDraftTitle);
  await expect(title).toHaveValue(detachedDraftTitle);
  await expect.poll(() => page.evaluate((expectedTitle) => (
    Object.values(sessionStorage).some((storedValue) => {
      try {
        return JSON.parse(storedValue)?.draft?.title === expectedTitle;
      } catch {
        return false;
      }
    })
  ), detachedDraftTitle)).toBe(true);
  await page.locator('[data-view="requests"]').click();
  await expect(page.getByRole('button', { name: 'Änderung bearbeiten' })).toBeVisible();

  const olderLoad = fixture.holdNextCatalogLoad();
  await page.locator('[data-view="employee"]').click();
  await expect.poll(() => fixture.catalogReads.filter(
    ({ context }) => context === olderLoad.context,
  )).toEqual([{ context: olderLoad.context, section: 'sites' }]);

  const currentCatalog = catalogPayload();
  currentCatalog.catalog.rooms[0] = {
    ...currentCatalog.catalog.rooms[0],
    name: 'Current Room',
    capacity: 24,
  };
  fixture.replaceCatalog(currentCatalog);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Änderung bearbeiten' }).click();

  await expect(page.locator('#productionTitle')).toHaveValue('Updated conference');
  await expect(page.locator('#productionRoom')).toHaveValue('room-a');
  await expect(page.locator('[data-room-id="room-a"]')).toContainText('Current Room');
  await expect(page.locator('#productionInternal')).toHaveValue('2');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await expect(page.getByText('Der Raum ist im gewählten Zeitraum verfügbar.')).toBeVisible();
  expect(fixture.availabilityChecks).toEqual([{
    path: '/api/v1/application/room-availability',
    csrf: CSRF_TOKEN,
    body: {
      roomId: 'room-a',
      startsAt: resubmission.startsAt,
      endsAt: resubmission.endsAt,
      resubmissionRequestId: REQUEST_ID,
    },
  }]);
  await expect(page.locator('#toast')).toBeEmpty();

  const staleCompletion = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/application/catalog'
      && url.searchParams.get('section') === 'costCenters'
      && url.searchParams.get('context') === olderLoad.context;
  });
  olderLoad.release();
  await staleCompletion;
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));

  expect(fixture.catalogReads.filter(({ context }) => context === olderLoad.context)).toEqual([
    { context: olderLoad.context, section: 'sites' },
    { context: olderLoad.context, section: 'rooms' },
    { context: olderLoad.context, section: 'services' },
    { context: olderLoad.context, section: 'equipment' },
    { context: olderLoad.context, section: 'cateringPackages' },
    { context: olderLoad.context, section: 'cateringItems' },
    { context: olderLoad.context, section: 'costCenters' },
  ]);
  await expect(page.locator('#productionTitle')).toHaveValue('Updated conference');
  await expect(page.locator('[data-room-id="room-a"]')).toContainText('Current Room');
  await expect(page.locator('#productionInternal')).toHaveValue('2');
  await expect(page.locator('#toast')).toBeEmpty();
  await expect(page.locator('#viewTitle')).toHaveText('Konferenzanfrage');
  expect(fixture.writes).toHaveLength(0);
});

test('EMP-01 EMP-07: Employee production flow invalidates availability after a non-conflict request creation failure', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    requestCreateErrors: [{ status: 503, code: 'SERVICE_UNAVAILABLE' }],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();

  const availability = page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' });
  await availability.click();
  await advanceEmployeeToReview(page);
  const submit = page.getByRole('button', { name: 'Anfrage absenden' });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: 'Raum ändern' }).click();
  await expect(availability).toBeVisible();

  await availability.click();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();
  expect(fixture.availabilityChecks).toHaveLength(2);
  expect(fixture.writes).toHaveLength(1);
});

test('CO-301: multiline requirements survive review, submission and the returned request', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  const special = "Bitte Wasser & O'Neills Tee.\nDanach Raum lüften.";
  const dietary = 'Ohne Nüsse.\nEine vegetarische Portion.';
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await fillEmployeeSchedule(page);
  if (!await page.locator('[data-request-optional-notes]').evaluate((node) => node.open)) {
    await page.locator('[data-request-optional-notes] > summary').click();
  }
  await page.locator('#productionSpecial').fill(special);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.locator('#productionDietary').fill(dietary);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.locator('[data-step-panel="6"]')).toContainText('Danach Raum lüften.');
  // Two events in one task exercise the in-flight guard before a response can arrive.
  await page.getByRole('button', { name: 'Anfrage absenden' }).evaluate((control) => {
    control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(page.locator('[data-ux-submission-success]')).toBeVisible();
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.requestEnvelopes[0].request).toMatchObject({
    specialRequirements: special, dietaryRequirements: dietary,
  });
  expect(fixture.requests()[0].details).toMatchObject({ specialRequirements: special, dietaryRequirements: dietary });
  await expect(page.locator('#app')).toContainText('Danach Raum lüften.');
  await expect(page.locator('#app dd').filter({ hasText: 'Danach Raum lüften.' }))
    .toHaveCSS('white-space', 'pre-line');
});

for (const language of ['de', 'en']) {
  test(`CO-301: ${language} text errors identify and focus the field before moving on`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    if (!await page.locator('[data-request-optional-notes]').evaluate((node) => node.open)) {
    await page.locator('[data-request-optional-notes] > summary').click();
  }
    const special = page.locator('#productionSpecial');
    await special.fill('<script>alert(1)</script>');
    await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
    await expect(special).toBeFocused();
    await expect(special).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#productionEmployeeStatus')).toContainText(language === 'de' ? 'spitze Klammern' : 'angle brackets');
    expect(fixture.requestEnvelopes).toHaveLength(0);
    await special.fill('First line\nSecond line');
    await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
    await expect(page.locator('[data-step-panel="2"]')).toBeVisible();
    await expect(special).not.toHaveAttribute('aria-invalid', 'true');
  });
}

async function failRepeatedRequest(page, options = {}, language = 'de') {
  await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
  const fixture = await installProductionApplicationFixture(page, {
    requestCreateErrors: [{ status: 503, code: 'SERVICE_UNAVAILABLE' }],
    ...options,
  });
  fixture.requests().push({
    ...confirmedV2RequestFixture(),
    id: REPEAT_SOURCE_ID,
    status: 'Cancelled',
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: language === 'de' ? 'Erneut anfragen' : 'Request again', exact: true }).click();
  await page.locator('#productionTitle').fill('Edited repeated request');
  if (!await page.locator('[data-request-optional-notes]').evaluate((node) => node.open)) {
    await page.locator('[data-request-optional-notes] > summary').click();
  }
  await page.locator('#productionSpecial').fill('First retained line\nSecond retained line');
  await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
  await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability' }).click();
  for (let step = 3; step <= 6; step += 1) {
    await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
  }
  await page.getByRole('button', { name: language === 'de' ? 'Anfrage absenden' : 'Submit request', exact: true }).click();
  await expect(page.getByRole('button', {
    name: language === 'de' ? 'Ergebnis in Meine Anfragen prüfen' : 'Check result in My requests',
  })).toBeFocused();
  return fixture;
}

test('CO-301: repeated-request outcome inspection preserves the editor and workflow for retry', async ({ page }) => {
  const fixture = await failRepeatedRequest(page);
  const inspect = page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' });
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Meine Anfragen', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Updated conference');
  await expect(dialog.getByRole('button', { name: 'Schließen', exact: true })).toBeFocused();
  expect(fixture.requestEnvelopes).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(inspect).toBeFocused();
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
  await expect(page.locator('#productionSpecial')).toHaveValue('First retained line\nSecond retained line');
  await page.getByRole('button', { name: 'Raum erneut prüfen' }).click();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('[data-ux-submission-success]')).toBeVisible();
  expect(fixture.requestEnvelopes).toHaveLength(2);
  expect(fixture.requestEnvelopes[1]).toEqual(fixture.requestEnvelopes[0]);
  expect(fixture.workflowWrites).toHaveLength(1);
  expect(fixture.requests()).toHaveLength(2);
  expect(fixture.requests()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: REPEAT_SOURCE_ID, status: 'Cancelled' }),
    expect.objectContaining({ id: REQUEST_ID, status: 'Submitted' }),
  ]));
});

test('CO-301: repeated-request lost response can be inspected without another write', async ({ page }) => {
  const fixture = await failRepeatedRequest(page, { requestCreateErrors: [], loseCreatedResponse: true });
  await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Meine Anfragen', exact: true });
  await expect(dialog).toContainText('Edited repeated request');
  await expect(dialog).toContainText('Zur Prüfung');
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.workflowWrites).toHaveLength(1);
  expect(fixture.requests()).toHaveLength(2);
  expect(fixture.requests()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: REPEAT_SOURCE_ID, status: 'Cancelled' }),
    expect.objectContaining({ id: REQUEST_ID, status: 'Submitted' }),
  ]));
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).click();
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
});

test('CO-301: English repeated-request inspection keeps native dialog focus and bounded layout', async ({ page }) => {
  const fixture = await failRepeatedRequest(page, {}, 'en');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'My requests', exact: true });
  await expect(dialog).toContainText('Updated conference');
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await expect(dialog).toContainText('Cancelled');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Check result in My requests' })).toBeFocused();
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
  expect(fixture.requestEnvelopes).toHaveLength(1);
});

test('CO-301: repeated-request inspection read failure retains the draft and does not write', async ({ page }) => {
  const fixture = await failRepeatedRequest(page);
  fixture.failNextRequestRead(503);
  await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Meine Anfragen', exact: true });
  await expect(dialog).toContainText('Die Aktion konnte nicht sicher abgeschlossen werden.');
  await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).click();
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.workflowWrites).toHaveLength(1);
});

test('CO-301: closing repeated-request inspection ignores its delayed read without losing the draft', async ({ page }) => {
  const fixture = await failRepeatedRequest(page);
  const release = fixture.holdNextRequestRead();
  const response = page.waitForResponse(value => new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.request().method() === 'GET');
  await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Meine Anfragen', exact: true });
  await expect(dialog.locator('[aria-busy="true"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  release();
  await response;
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
  await expect(page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' })).toBeFocused();
  expect(fixture.requestEnvelopes).toHaveLength(1);
});

for (const authorityStatus of [401, 403]) {
  test(`CO-301: repeated-request inspection ${authorityStatus} clears editor authority and the dialog`, async ({ page }) => {
    const fixture = await failRepeatedRequest(page);
    fixture.failNextRequestRead(authorityStatus);
    await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
    await expect(page.locator('[data-authority-invalid="true"]')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Meine Anfragen', exact: true })).toHaveCount(0);
    await expect(page.locator('#productionTitle')).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
    expect(fixture.requestEnvelopes).toHaveLength(1);
    expect(fixture.workflowWrites).toHaveLength(1);
  });
}

test('CO-301: failed submission exposes keyboard recovery and retains the same workflow for an explicit retry', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    requestCreateErrors: [{ status: 503, code: 'SERVICE_UNAVAILABLE' }],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.getByRole('button', { name: 'Anfrage absenden' })).toBeDisabled();
  await expect(page.getByText('Ihre Eingaben bleiben erhalten.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' })).toBeFocused();
  const recover = page.getByRole('button', { name: 'Raum erneut prüfen' });
  await page.keyboard.press('Tab');
  await expect(recover).toBeFocused();
  await expect(recover).toHaveAttribute('aria-describedby', 'productionSubmissionRecovery');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-step-panel="2"] h2')).toBeFocused();
  await expect(page.locator('#productionTitle')).toHaveValue('Customer workshop');
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('[data-ux-submission-success]')).toBeVisible();
  expect(fixture.requestEnvelopes).toHaveLength(2);
  expect(fixture.requestEnvelopes[0]).toEqual(fixture.requestEnvelopes[1]);
  expect(fixture.availabilityChecks).toHaveLength(2);
});

test('CO-301: a lost committed response offers outcome inspection without repeating the write', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { loseCreatedResponse: true });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
  await expect(page.locator('#viewTitle')).toHaveText('Meine Anfragen');
  await expect(page.locator('#app')).toContainText('Customer workshop');
  expect(fixture.requestEnvelopes).toHaveLength(1);
  expect(fixture.requests()).toHaveLength(1);
});

test('EMP-03: Employee room cards use each projected price currency', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.rooms[0].price = { amountMinor: 2_500, currency: 'CHF' };
  await installProductionApplicationFixture(page, { catalog });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);

  await expect(page.locator('[data-room-id="room-a"] .price')).toContainText('CHF');
});

test('EMP-07: Employee rebases a conflicted resubmission and preserves the editor draft', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    requestCreateErrors: [{ status: 409, code: 'REQUEST_CONFLICT', latestVersion: 2 }],
  });
  fixture.requests().push({
    ...confirmedV2RequestFixture(),
    status: 'Change Requested',
    statusReason: 'Please revise the request.',
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Änderung bearbeiten' }).click();

  await page.locator('#productionTitle').fill('Preserved resubmission draft');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Änderung erneut einreichen' }).click();

  await expect(page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' })).toBeVisible();
  await expect(page.locator('#productionTitle')).toHaveValue('Preserved resubmission draft');
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await expect(page.getByText('Ihre Änderungen bleiben in diesem Formular erhalten.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Raum erneut prüfen' })).toBeVisible();
  await page.getByRole('button', { name: 'Änderung erneut einreichen' }).click();

  await expect(page.locator('#viewTitle')).toHaveText('Meine Anfragen');
  const completion = page.locator('[data-ux-submission-success]');
  await expect(completion).toBeFocused();
  await expect(completion.getByText('Änderung erfolgreich eingereicht', { exact: true })).toBeVisible();
  expect(fixture.writes).toHaveLength(2);
  expect(fixture.writes.map(({ body }) => body.expectedVersion)).toEqual([1, 2]);
  expect(fixture.writes.map(({ body }) => body.request.title)).toEqual([
    'Preserved resubmission draft',
    'Preserved resubmission draft',
  ]);
});

test('EMP-03: Employee production flow exposes occupied, transport-error, and available states', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    availabilityResponses: [
      { available: false, conflictCount: 1 },
      new Error('upstream unavailable'),
      { available: true, conflictCount: 0 },
    ],
    holdAvailability: true,
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  const check = page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' });

  await check.click();
  await expect(page.getByText('Raumverfügbarkeit wird geprüft …')).toBeVisible();
  await expect(check).toBeDisabled();
  fixture.releaseAvailability();
  await expect(page.getByText(/Der Raum ist im gewählten Zeitraum belegt/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  await check.click();
  await expect(page.getByText(/konnte nicht sicher geprüft werden/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  await check.click();
  await expect(page.getByText('Der Raum ist im gewählten Zeitraum verfügbar.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();
  expect(fixture.availabilityChecks).toHaveLength(3);
  expect(fixture.writes).toHaveLength(0);
});

test('EMP-02 EMP-03: Employee production flow blocks availability checks without an authoritative site timezone', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { timeZone: null });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();

  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();

  await expect(page.getByText(/keine gültige Zeitzone konfiguriert/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  expect(fixture.availabilityChecks).toHaveLength(0);
  expect(fixture.writes).toHaveLength(0);
});

test('confirmed-booking dialog presents an inactive current Room but accepts only active targets', async ({ page }) => {
  const catalog = catalogPayload();
  const currentRequest = confirmedRequestFixture();
  catalog.catalog.rooms = [{
    id: 'room-b', siteId: 'berlin', name: 'Room B', capacity: 20, active: true,
    price: { amountMinor: 0, currency: 'EUR' },
  }];
  const fixture = await installProductionApplicationFixture(page, {
    catalog,
    requestRoomContext: {
      locationsRevision: 1,
      room: {
        id: 'room-a', siteId: 'retired-site', name: 'Retired Room', capacity: 12, active: false,
      },
      site: {
        id: 'retired-site', name: 'Retired Site', active: false, timeZone: 'Europe/Berlin',
      },
    },
  });
  fixture.requests().push(currentRequest);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await expect(page.getByText('Retired Room · 12')).toBeVisible();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  const dialog = page.getByRole('dialog');

  await expect(dialog.locator('select')).toHaveValue('room-a');
  await expect(dialog.locator('option[value="room-a"]')).toHaveCount(1);
  await expect(dialog.locator('option[value="room-a"]')).toHaveAttribute('disabled', 'disabled');
  await expect(dialog.locator('option[value="room-a"]')).toHaveJSProperty('disabled', true);
  await expect(dialog.locator('option[value="room-b"]')).toBeEnabled();
  await expect(dialog).toContainText('Wählen Sie für die Änderung einen aktiven Raum');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Bitte wählen Sie einen Raum');

  await dialog.locator('select').selectOption('room-b');
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('500');
  await dialog.locator(`#changeExternal-${REQUEST_ID}`).fill('1');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();

  await expect(dialog.getByRole('alert')).toContainText(
    'Bitte wählen Sie einen Raum, ein gültiges zukünftiges Zeitfenster und mindestens eine teilnehmende Person.',
  );
  expect(fixture.writes).toHaveLength(0);

  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');
  await dialog.locator(`#changeExternal-${REQUEST_ID}`).fill('0');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('Der Änderungsantrag wurde eingereicht.');
  await expect(page.getByText('Freigabe ausstehend')).toBeVisible();
  expect(fixture.writes).toEqual([{
    path: `/api/v1/requests/${REQUEST_ID}/booking-change`,
    csrf: CSRF_TOKEN,
    body: {
      schemaVersion: 2,
      expectedVersion: 1,
      request: {
        title: 'Konferenzanfrage',
        roomId: 'room-b',
        startsAt: currentRequest.startsAt,
        endsAt: currentRequest.endsAt,
        internalParticipants: 3,
        externalParticipants: 0,
        serviceIds: [],
        catering: { participantCount: 0, packageSelection: null, itemQuantities: [] },
        dietaryRequirements: null,
        specialRequirements: null,
        allocations: [],
        configurationRevisions: {
          organization: 1,
          locations: 1,
          catalogue: 1,
          bookingPolicies: 1,
          costAllocation: 1,
        },
      },
    },
  }]);
  expect(fixture.bookingChange()).toMatchObject({
    status: 'pending',
    roomId: 'room-b',
    internalParticipants: 3,
    externalParticipants: 0,
  });
});

test('confirmed-booking dialog fails closed when the current inactive Site has no timezone', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.rooms = [];
  const fixture = await installProductionApplicationFixture(page, {
    catalog,
    requestRoomContext: {
      locationsRevision: 1,
      room: {
        id: 'room-a', siteId: 'retired-site', name: 'Retired Room', capacity: 12, active: false,
      },
      site: { id: 'retired-site', name: 'Retired Site', active: false, timeZone: null },
    },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();

  await expect(page.getByText(/keine gültige Zeitzone konfiguriert/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(fixture.writes).toHaveLength(0);
});

test('confirmed inactive Room context with a stale locations revision fails closed', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.rooms = [];
  const fixture = await installProductionApplicationFixture(page, {
    catalog,
    catalogLocationsRevision: 1,
    requestRoomContext: {
      locationsRevision: 2,
      room: {
        id: 'room-a', siteId: 'retired-site', name: 'Stale Retired Room', capacity: 12, active: false,
      },
      site: {
        id: 'retired-site', name: 'Retired Site', active: false, timeZone: 'Europe/Berlin',
      },
    },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  await expect(page.getByText('Stale Retired Room · 12')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  await expect(page.locator('#toast')).toContainText('zwischenzeitlich geändert');
  await expect(page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' })).toHaveCount(0);
  expect(fixture.writes).toHaveLength(0);
});

test('confirmed inactive Room print uses the authoritative context label and timezone', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.rooms = [];
  const currentRequest = confirmedRequestFixture();
  const fixture = await installProductionApplicationFixture(page, {
    catalog,
    requestRoomContext: {
      locationsRevision: 1,
      room: {
        id: 'room-a', siteId: 'retired-site', name: 'Retired Room', capacity: 12, active: false,
      },
      site: {
        id: 'retired-site', name: 'Retired Site', active: false, timeZone: 'Europe/Berlin',
      },
    },
  });
  fixture.requests().push(currentRequest);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await expect(page.getByText('Retired Room · 12')).toBeVisible();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;
  const expectedStart = new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(Date.parse(currentRequest.startsAt));
  await expect(popup.locator('body')).toContainText('Retired Room · 12');
  await expect(popup.locator('body')).toContainText(expectedStart);
});

test('EMP-14 EMP-15 API-02 Guest and print show finite values and conceal legacy prose', async ({ page }, testInfo) => {
  const fixture = await installProductionApplicationFixture(page, {
    requestRoomContextSchemaVersion: 3,
    requestRoomContext: {
      locationsRevision: 1,
      room: {
        id: 'room-a', siteId: 'berlin', name: 'Room A', capacity: 12, active: true,
        floor: '1', floorplanAssetId: null, mediaAssetIds: [],
        accessibility: ['Step-free access'],
        guestPublicValues: { floorNumber: 1, accessibilityFeatures: ['step_free_entry'] },
      },
      site: {
        id: 'berlin', name: 'Berlin', active: true, timeZone: 'Europe/Berlin',
      },
      guestPublicValues: {
        publicTransport: 'available', parking: 'available', arrival: 'reception',
        accessibilityFeatures: ['lift'],
      },
      guestPresentation: {
        address: {
          line1: 'Main Street 1', line2: null, postalCode: '10115', city: 'Berlin', countryCode: 'DE',
        },
        publicTransport: 'S-Bahn Hauptbahnhof',
        arrival: 'Use the south entrance',
        parking: 'Visitor parking P2',
        reception: 'Show a photo ID at reception',
        building: 'Building B, second floor',
        visitorNotes: 'Please arrive 15 minutes early',
        accessibility: 'Aufzug vorhanden',
        wifiPolicy: 'credentials_on_arrival',
        wifiNetworkName: 'Conference Guest',
        contact: {
          name: 'Conference Management', email: 'events@example.test', phone: '+49 30 555 0100',
        },
        routeUrl: 'https://www.openstreetmap.org/',
      },
    },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  await page.getByRole('button', { name: 'Gästeinformationen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Main Street 1, 10115 Berlin, DE');
  await expect(dialog.getByText('Beginn', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Ende', { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText(confirmedRequestFixture().startsAt);
  await expect(dialog).toContainText('Etage');
  await expect(dialog).toContainText('Stufenloser Zugang');
  await expect(dialog).toContainText('Aufzug');
  await expect(dialog).toContainText('An der Rezeption anmelden');
  await expect(dialog).toContainText('1');
  await expect(dialog).not.toContainText('Step-free access');
  await expect(dialog).not.toContainText('S-Bahn Hauptbahnhof');
  await expect(dialog).not.toContainText('Use the south entrance');
  await expect(dialog).not.toContainText('Visitor parking P2');
  await expect(dialog).not.toContainText('Show a photo ID at reception');
  await expect(dialog).not.toContainText('Building B, second floor');
  await expect(dialog).not.toContainText('Please arrive 15 minutes early');
  await expect(dialog).toContainText('Zugangsdaten bei Ankunft');
  await expect(dialog).not.toContainText('Conference Guest');
  await expect(dialog).toContainText('events@example.test');
  await expect(dialog.getByRole('link', { name: 'Route öffnen' }))
    .toHaveAttribute('href', 'https://www.openstreetmap.org/');
  await expect(dialog).not.toContainText(/Passwort|provider/i);
  await attachCustomerScreenEvidence(page, testInfo, { screen: '12', state: 'published-public-information', roles: ['employee'], surface: dialog });

  const popupPromise = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;
  await expect(popup.locator('body')).not.toContainText('Use the south entrance');
  await expect(popup.locator('body')).not.toContainText('Building B, second floor');
  await expect(popup.locator('body')).not.toContainText('Please arrive 15 minutes early');
  await expect(popup.locator('body')).not.toContainText('Conference Guest');
  await expect(popup.locator('body')).toContainText('An der Rezeption anmelden');
  await expect(popup.getByRole('link', { name: 'Route öffnen' }))
    .toHaveAttribute('href', 'https://www.openstreetmap.org/');
  await expect(popup.locator('body')).not.toContainText(/Passwort|provider/i);
  await expect(popup.locator('body')).not.toContainText(REQUEST_ID);
  expect(await popup.title()).toBe('Willkommens-PDF');
  await expect(popup.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    'content',
    /default-src 'none'.*script-src 'none'.*img-src 'none'.*connect-src 'none'/,
  );
  await expect(popup.locator('script, style, img')).toHaveCount(0);
  await expect(popup.locator('link[rel="stylesheet"]')).toHaveCount(2);
  await expect(popup.getByRole('button', { name: 'Drucken / Als PDF speichern' })).toBeEnabled();
  await expect(popup.locator('.guest-print-hero')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(popup.locator('.guest-print-hero')).toHaveCSS('border-bottom-color', 'rgb(122, 31, 61)');
  await expect(popup.locator('.guest-print-facts article')).toHaveCount(4);
  expect(await popup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await attachGuestPrintEvidence(popup, testInfo, 'guest-welcome');

  await popup.getByRole('button', { name: 'Drucken / Als PDF speichern' }).focus();
  await expect(popup.getByRole('button', { name: 'Drucken / Als PDF speichern' })).toBeFocused();
  await popup.emulateMedia({ media: 'print' });
  await expect(popup.locator('.print-action')).toBeHidden();
  await expect(popup.locator('.guest-print-grid')).toHaveCSS('display', 'grid');
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  await popup.close();
});

for (const language of ['de', 'en']) {
  test(`CO-317: EMP-14 EMP-15 bounded public content keeps every field in multipage A4 and print CSS in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const longValue = (label, maximum) => `${label} ${'W'.repeat(maximum - label.length - 5)} End`;
    const title = longValue('Public meeting', 160);
    const roomName = longValue('Public room', 160);
    const siteName = longValue('Public site', 160);
    const address = { line1: longValue('Public address', 160), line2: longValue('Public building', 160),
      postalCode: '10115', city: longValue('Public city', 120), countryCode: 'DE' };
    const contact = { name: longValue('Public reception', 160),
      email: `${'g'.repeat(64)}@${`${'w'.repeat(63)}.`.repeat(2)}${'w'.repeat(56)}.test`, phone: '+49 30 555 0100' };
    const catalog = catalogPayload();
    catalog.catalog.rooms[0].name = roomName; catalog.catalog.sites[0].name = siteName;
    const fixture = await installProductionApplicationFixture(page, { catalog, requestRoomContextSchemaVersion: 3,
      requestRoomContext: { locationsRevision: 1,
        room: { id: 'room-a', siteId: 'berlin', name: roomName, capacity: 12, active: true,
          floor: null, floorplanAssetId: null, mediaAssetIds: [], accessibility: [],
          guestPublicValues: { floorNumber: 200, accessibilityFeatures: ['step_free_entry', 'hearing_loop'] } },
        site: { id: 'berlin', name: siteName, active: true, timeZone: 'Europe/Berlin' },
        guestPublicValues: { publicTransport: 'available', parking: 'available', arrival: 'reception',
          accessibilityFeatures: ['lift', 'accessible_toilet'] },
        guestPresentation: { address, contact, routeUrl: 'https://www.openstreetmap.org/',
          publicTransport: null, arrival: null, parking: null, reception: null, building: null,
          visitorNotes: null, accessibility: null, wifiPolicy: 'credentials_on_arrival', wifiNetworkName: null },
      },
    });
    const request = confirmedV2RequestFixture();
    request.details = { ...request.details, title,
      specialRequirements: 'PRIVATE_REQUEST_REQUIREMENTS_SENTINEL', dietaryRequirements: 'PRIVATE_DIETARY_SENTINEL' };
    fixture.requests().push(request);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').click();
    const popupPromise = page.waitForEvent('popup');
    const trigger = page.getByRole('button', { name: language === 'de' ? 'Drucken / Als PDF speichern' : 'Print / Save as PDF', exact: true });
    await trigger.focus(); await page.keyboard.press('Enter');
    const popup = await popupPromise;
    const print = popup.locator('button.print-action');
    await expect(print).toBeEnabled();
    await expect(popup.locator('html')).toHaveAttribute('lang', language);
    const expectedText = [title, roomName, siteName, address.line1, address.line2, address.city, contact.name, contact.email, contact.phone,
      language === 'de' ? 'Zugangsdaten bei Ankunft' : 'Credentials provided on arrival'];
    for (const text of expectedText) await expect(popup.locator('body')).toContainText(text);
    const excludedText = [REQUEST_ID, USER_ID, TENANT_ID, CSRF_TOKEN,
      request.details.specialRequirements, request.details.dietaryRequirements];
    for (const text of excludedText) {
      await expect(popup.locator('body')).not.toContainText(text);
    }
    await expect(popup.locator('script, style, img, iframe, form')).toHaveCount(0);
    await expect(popup.locator('link[rel="stylesheet"]')).toHaveCount(2);
    await expect(popup.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content',
      /script-src 'none'.*style-src-attr 'none'.*img-src 'none'.*font-src 'none'.*connect-src 'none'/);
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    for (const width of [390, 768, 1366]) {
      await popup.setViewportSize({ width, height: 900 });
      expect(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    // Keep the phone-width print-media check meaningful in both engine projects.
    await popup.setViewportSize({ width: 390, height: 900 });
    await testInfo.attach(`guest-multipage-${language}-expected-public-fields`, {
      body: Buffer.from(JSON.stringify(expectedText, null, 2)), contentType: 'application/json',
    });
    await attachGuestPrintEvidence(popup, testInfo, `guest-multipage-${language}`, { minimumPages: 2, expectedText, excludedText });
    for (const text of expectedText) await expect(popup.locator('body')).toContainText(text);
    await expect(print).toBeVisible(); await expect(print).toBeEnabled();
    await popup.evaluate(() => { window.printCalls = 0; window.print = () => { window.printCalls++; }; });
    await print.focus(); await popup.keyboard.press('Enter');
    await expect.poll(() => popup.evaluate(() => window.printCalls)).toBe(1);
    await expect(print).toBeFocused();
    await popup.close();
    expect(fixture.writes).toHaveLength(0);
  });
}

test('CO-317: EMP-14 EMP-15 delayed print CSS preserves current focus and cannot survive a session lock', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Gästeinformationen' }).click();
  const dialog = page.getByRole('dialog');
  const stylesheet = await readFile(path.join(ROOT, 'assets/employee-ux.css'));
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.context().route(`${ORIGIN}/assets/employee-ux.css`, async (route) => {
    await pending;
    await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: stylesheet });
  });
  try {
    const popupPromise = page.waitForEvent('popup');
    await dialog.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
    const popup = await popupPromise;
    await expect(popup.locator('.print-action')).toBeDisabled();
    const close = dialog.getByRole('button', { name: 'Schließen', exact: true });
    await page.bringToFront(); await close.focus();
    await expect(close).toBeFocused();
    release();
    await expect(popup.locator('.print-action')).toBeEnabled();
    await expect(close).toBeFocused();
    await lockProductionApplication(page);
    await expect.poll(() => popup.isClosed()).toBe(true);
    await expect(page.locator('#app')).toBeEmpty();
    await expect(page.locator('dialog:not([data-inactivity-lock="true"])')).toHaveCount(0);
    expect(fixture.writes).toHaveLength(0);
  } finally { release(); }
});

test('EMP-15 unavailable print styles close the detached surface with a recoverable message', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Gästeinformationen' }).click();
  await page.context().route(`${ORIGIN}/assets/employee-ux.css`, (route) => route.abort());
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('dialog').getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page.getByText('Die Druckansicht konnte nicht geladen werden. Bitte erneut versuchen.', { exact: true })).toBeVisible();
});

test('EMP-15 stalled print styles time out and close the unusable popup', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Gästeinformationen' }).click();
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  await page.context().route(`${ORIGIN}/assets/employee-ux.css`, async (route) => {
    await stalled;
    await route.abort();
  });
  try {
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('dialog').getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
    const popup = await popupPromise;
    // Pending styles can defer WebKit rendering; inspect the actual DOM control state.
    const printButton = popup.locator('button.print-action');
    await expect(printButton).toHaveText('Drucken / Als PDF speichern');
    await expect(printButton).toBeDisabled();
    await expect.poll(() => popup.isClosed(), { timeout: 20_000 }).toBe(true);
    await expect(page.getByText('Die Druckansicht konnte nicht geladen werden. Bitte erneut versuchen.', { exact: true })).toBeVisible();
  } finally { release(); }
});

test('API-02 print popup is reserved inside the click before Guest context resolves', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    holdRoomContext: true,
    requestRoomContextSchemaVersion: 3,
    requestRoomContext: {
      locationsRevision: 1,
      room: {
        id: 'room-a', siteId: 'berlin', name: 'Room A', capacity: 12, active: true,
        floor: null, floorplanAssetId: null, mediaAssetIds: [], accessibility: [],
      },
      site: { id: 'berlin', name: 'Berlin', active: true, timeZone: 'Europe/Berlin' },
      guestPresentation: null,
    },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;
  await expect.poll(() => fixture.roomContextReads.length).toBe(1);
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  fixture.releaseRoomContext();
  await expect(popup.locator('body')).toContainText('Room A · 12');
  await popup.close();
});

test('API-02 downgraded Guest context clears and closes its reserved print popup', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    requestRoomContextSchemaVersion: 1,
    holdRoomContext: true,
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;

  // Deliver the invalid authority projection after the reserved shell loads,
  // keeping route teardown separate from the required fail-closed assertion.
  await popup.waitForLoadState('load');
  fixture.releaseRoomContext();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page.locator('#toast')).toContainText('Die Aktion konnte nicht sicher abgeschlossen werden.');
  expect(fixture.roomContextReads).toEqual([REQUEST_ID]);
});

test('API-02 blocked print popup reports a localized recoverable error', async ({ page }) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();

  await page.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  await expect(page.locator('#toast')).toContainText('Druckfenster wurde vom Browser blockiert');
  expect(fixture.roomContextReads).toHaveLength(0);
});

test('Conference Manager capability is independent and transitions server-owned request state', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push({
    id: REQUEST_ID,
    roomId: 'room-a',
    status: 'Submitted',
    statusReason: null,
    startsAt: '2026-09-15T07:00:00.000Z',
    endsAt: '2026-09-15T08:00:00.000Z',
    internalParticipants: 2,
    externalParticipants: 0,
    statusChangedAt: '2026-08-25T20:00:00.000Z',
    updatedAt: '2026-08-25T20:00:00.000Z',
  });

  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('[data-view="manager"]')).toBeVisible();
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(0);
  await page.locator('[data-view="manager"]').click();
  const managerTabs = page.getByRole('tablist', { name: 'Conference Manager' });
  await expect(managerTabs).toBeVisible();
  expect(await managerTabs.getByRole('tab').allTextContents()).toEqual([
    'Anfragen & Buchungen', 'Raumplanung', 'Reports', 'Administration',
  ]);
  await expect(managerTabs.getByRole('tab', { name: 'Anfragen & Buchungen' }))
    .toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.dashboard-grid').getByRole('button', { name: '1 Handlungsbedarf' }))
    .toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Suche' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Standort' })).toBeVisible();
  await page.getByRole('button', { name: 'Prüfung starten' }).click();
  await expect(page.locator('#toast')).toContainText('Workflow-Status wurde aktualisiert.');
  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();

  expect(fixture.writes).toHaveLength(1);
  expect(fixture.writes[0]).toMatchObject({
    csrf: CSRF_TOKEN,
    body: { transition: 'start_review' },
  });
});

test('MGR-01 MGR-04 MGR-05: Manager tabs expose inline room planning and visible server reports', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push({
    ...confirmedRequestFixture(),
    details: {
      title: 'Leadership Summit',
      serviceIds: ['svc-video'],
      cateringPackageId: 'package-standard',
      cateringQuantities: { coffee: 4 },
    },
  });

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Raumplanung' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Tagesübersicht der Raumbelegung.');
  await expect(page.getByRole('table')).toContainText('Room A');

  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect.poll(() => fixture.reportReads.length).toBe(1);
  const report = page.getByRole('tabpanel');
  await expect(report).toContainText('Raumauslastung');
  await expect(report).toContainText('Service-Nutzung');
  await expect(report).toContainText('Gebuchte Catering-Pakete');
  await expect(report).toContainText('Catering-Einzeloptionen');
  await expect(report.locator('.manager-report-metrics')).toContainText('Gebuchte Raumstunden');

  await page.getByRole('tab', { name: 'Administration' }).click();
  await expect(page.getByRole('button', { name: 'Business-Einstellungen', exact: true })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await expect(page.locator('[data-manager-business-settings-root]')).toBeVisible();
});

test('Conference Manager cancels a confirmed request through the exact non-destructive transition', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push(confirmedRequestFixture());

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Anfrage stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' });

  await expect(dialog).toContainText('Die bisherigen Anfragedaten bleiben erhalten.');
  await dialog.getByRole('button', { name: 'Anfrage stornieren' }).click();
  await expect(page.locator('#toast')).toContainText('Die Anfrage wurde storniert.');

  expect(fixture.writes).toEqual([{
    path: `/api/v1/requests/${REQUEST_ID}/transitions`,
    csrf: CSRF_TOKEN,
    body: { transition: 'cancel' },
    ifMatch: '"1"',
  }]);
  expect(fixture.requests()[0].status).toBe('Cancelled');
});

test('Conference Manager keeps a pending cancellation modal and surfaces the server conflict', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    holdTransition: true,
    transitionError: { status: 409, code: 'REQUEST_CONFLICT' },
  });
  fixture.requests().push(confirmedRequestFixture());

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Anfrage stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' });
  const confirm = dialog.getByRole('button', { name: 'Anfrage stornieren' });
  const dismiss = dialog.getByRole('button', { name: 'Anfrage beibehalten' });
  await confirm.click();
  await expect.poll(() => fixture.writes.length).toBe(1);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(dismiss).toBeDisabled();

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/transitions`
  ));
  fixture.releaseTransition();
  await response;
  await expect(dialog.getByRole('alert')).toContainText('zwischenzeitlich geändert');
  await expect(confirm).toBeEnabled();
  await expect(dismiss).toBeEnabled();
  expect(fixture.writes).toHaveLength(1);
});

test('Conference Manager serializes a direct transition across workspace navigation', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    holdTransition: true,
  });
  fixture.requests().push({
    ...confirmedRequestFixture(),
    status: 'Submitted',
  });

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Prüfung starten' }).click();
  await expect.poll(() => fixture.writes.length).toBe(1);
  await page.locator('[data-view="welcome"]').click();
  await page.locator('[data-view="manager"]').click();
  await expect(page.getByRole('button', { name: 'Prüfung starten' })).toBeDisabled();

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/transitions`
  ));
  fixture.releaseTransition();
  await response;
  await expect(page.getByRole('button', { name: 'Bestätigen' })).toBeEnabled();
  expect(fixture.writes).toHaveLength(1);
});

for (const language of ['de', 'en']) {
  for (const view of ['requests', 'manager']) {
    test(`CO-299: ${view} capacity feedback preserves the confirmed booking and supports correction in ${language}`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const catalog = catalogPayload();
      catalog.catalog.rooms.push({
        id: 'room-b', siteId: 'berlin', name: 'Small room', capacity: 4, active: true,
        price: { amountMinor: 0, currency: 'EUR' },
      });
      const fixture = await installProductionApplicationFixture(page, {
        catalog,
        roles: view === 'manager' ? ['employee', 'conference_manager'] : ['employee'],
      });
      const currentRequest = { ...confirmedRequestFixture(), internalParticipants: 12 };
      fixture.requests().push(currentRequest);
      await page.goto(`${ORIGIN}/`);
      await page.locator(`[data-view="${view}"]`).click();
      const changeLabel = language === 'de' ? 'Bestätigte Buchung ändern' : 'Change confirmed booking';
      await page.getByRole('button', { name: changeLabel, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: changeLabel, exact: true });
      const room = dialog.locator(`#changeRoom-${REQUEST_ID}`);
      const internal = dialog.locator(`#changeInternal-${REQUEST_ID}`);
      const external = dialog.locator(`#changeExternal-${REQUEST_ID}`);
      const submit = dialog.getByRole('button', { name: language === 'de' ? 'Änderung einreichen' : 'Submit change', exact: true });
      const alert = dialog.getByRole('alert');

      await external.fill('1');
      await submit.click();
      await expect(alert).toContainText(language === 'de' ? '12 Plätze für 13 Teilnehmende' : '12 seats for 13 participants');
      await expect(room).toBeFocused();
      for (const control of [room, internal, external]) await expect(control).toHaveAttribute('aria-invalid', 'true');
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.requests()[0]).toEqual(currentRequest);

      await external.fill('0');
      await expect(alert).toBeEmpty();
      for (const control of [room, internal, external]) await expect(control).not.toHaveAttribute('aria-invalid');
      await room.selectOption('room-b');
      await submit.click();
      await expect(alert).toContainText(language === 'de' ? '4 Plätze für 12 Teilnehmende' : '4 seats for 12 participants');
      await expect(room).toHaveValue('room-b');
      await expect(internal).toHaveValue('12');
      await expect(submit).toBeEnabled();
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.requests()[0]).toEqual(currentRequest);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await internal.fill('3');
      await external.fill('1');
      await submit.click();
      await expect(dialog).toHaveCount(0);
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.writes[0]).toMatchObject({
        csrf: CSRF_TOKEN,
        body: { schemaVersion: 2, expectedVersion: 1,
          request: { roomId: 'room-b', internalParticipants: 3, externalParticipants: 1 } },
      });
      expect(fixture.requests()[0]).toEqual(currentRequest);
      expect(fixture.bookingChange().status).toBe('pending');
    });
  }
}

test('Conference Manager proposes and self-approves one confirmed booking change in the same session', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push(confirmedRequestFixture());

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();

  await expect(page.locator('#toast')).toContainText('Der Änderungsantrag wurde eingereicht.');
  await expect(page.getByRole('button', { name: 'Änderung freigeben' })).toBeVisible();
  await page.getByRole('button', { name: 'Änderung freigeben' }).click();
  await expect(page.locator('#toast')).toContainText('Die Änderung wurde erfolgreich umgesetzt.');

  expect(fixture.writes).toHaveLength(1);
  expect(fixture.writes[0]).toMatchObject({
    path: `/api/v1/requests/${REQUEST_ID}/booking-change`,
    csrf: CSRF_TOKEN,
    body: {
      schemaVersion: 2,
      expectedVersion: 1,
      request: { internalParticipants: 3 },
    },
  });
  expect(fixture.writes[0].body).not.toHaveProperty('tenantId');
  expect(fixture.writes[0].body).not.toHaveProperty('userId');
  expect(fixture.decisionWrites).toEqual([{
    path: `/api/v1/requests/${REQUEST_ID}/booking-change/33333333-3333-4333-8333-333333333333/decision`,
    csrf: CSRF_TOKEN,
    body: { decision: 'approve' },
  }]);
});

test('Conference Manager rejects a booking change through the exact accessible decision contract', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChange: bookingChangeFixture(),
    holdBookingDecision: true,
  });
  const currentRequest = confirmedRequestFixture();
  fixture.requests().push(currentRequest);

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Änderung ablehnen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Änderung ablehnen' });
  const reason = dialog.getByLabel('Begründung');
  const reject = dialog.getByRole('button', { name: 'Änderung ablehnen' });
  const dismiss = dialog.getByRole('button', { name: 'Abbrechen' });

  await expect(reason).toHaveAttribute('required', 'required');
  await reject.click();
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert')).toHaveText('Für diese Aktion ist eine Begründung erforderlich.');
  await expect(reason).toBeFocused();

  await reason.fill('The requested room change is not available.');
  await expect(reason).not.toHaveAttribute('aria-invalid');
  await expect(dialog.getByRole('alert')).toBeEmpty();
  await reject.click();
  await expect.poll(() => fixture.decisionWrites.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(reject).toBeDisabled();
  await expect(dismiss).toBeDisabled();

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname
      === `/api/v1/requests/${REQUEST_ID}/booking-change/33333333-3333-4333-8333-333333333333/decision`
  ));
  fixture.releaseBookingDecision();
  await response;

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('Der Änderungsantrag wurde abgelehnt.');
  await expect(page.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toBeEnabled();
  expect(fixture.decisionWrites).toEqual([{
    path: `/api/v1/requests/${REQUEST_ID}/booking-change/33333333-3333-4333-8333-333333333333/decision`,
    csrf: CSRF_TOKEN,
    body: {
      decision: 'reject',
      reason: 'The requested room change is not available.',
    },
  }]);
  expect(fixture.requests()[0]).toEqual(currentRequest);
  expect(fixture.bookingChange()).toBeNull();
});

test('Conference Manager restores request controls after one failed booking-change proposal', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChangeProposalError: { status: 409, code: 'REQUEST_CONFLICT' },
    holdBookingProposal: true,
  });
  fixture.requests().push(confirmedRequestFixture());

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  const change = page.getByRole('button', { name: 'Bestätigte Buchung ändern' });
  const cancelRequest = page.getByRole('button', { name: 'Anfrage stornieren' });
  await change.click();
  const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');
  const submit = dialog.getByRole('button', { name: 'Änderung einreichen' });
  const dismiss = dialog.getByRole('button', { name: 'Abbrechen' });
  await submit.evaluate((control) => {
    control.click();
    control.click();
  });
  await expect.poll(() => fixture.writes.length).toBe(1);
  await expect(submit).toBeDisabled();
  await expect(dismiss).toBeDisabled();
  await expect(change).toBeDisabled();
  await expect(cancelRequest).toBeDisabled();

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/booking-change`
    && value.request().method() === 'POST'
  ));
  fixture.releaseBookingProposal();
  await response;

  await expect(dialog.getByRole('alert')).toContainText('zwischenzeitlich geändert');
  await expect(submit).toBeEnabled();
  await expect(dismiss).toBeEnabled();
  await expect(change).toBeEnabled();
  await expect(cancelRequest).toBeEnabled();
  await dismiss.click();
  await expect(dialog).toHaveCount(0);
  expect(fixture.writes).toHaveLength(1);
});

for (const view of ['requests', 'manager']) {
  test(`CO-299: ${view} reduces participants with an unused catering headcount`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      roles: ['employee', 'conference_manager'],
    });
    const current = confirmedV2RequestFixture();
    current.internalParticipants = 8;
    current.externalParticipants = 2;
    current.details.catering.participantCount = 10;
    current.pricing.catering.participantCount = 10;
    fixture.requests().push(current);

    await page.goto(`${ORIGIN}/`);
    await page.locator(`[data-view="${view}"]`).click();
    await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
    const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
    await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('4');
    await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#toast')).toContainText('Die Änderung wurde erfolgreich umgesetzt.');
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.writes[0]).toMatchObject({
      csrf: CSRF_TOKEN,
      body: { expectedVersion: 1, request: {
        internalParticipants: 4, externalParticipants: 2,
        catering: { participantCount: 6, packageSelection: null, itemQuantities: [] },
      } },
    });
    expect(fixture.requests()[0]).toMatchObject({
      version: 2, internalParticipants: 4, externalParticipants: 2, status: 'Confirmed',
    });
    expect(fixture.decisionWrites).toHaveLength(0);
  });
}

test('Conference Manager applies a participant-only v2 booking change without a decision step', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push(confirmedV2RequestFixture());

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');
  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();

  await expect(page.locator('#toast')).toContainText('Die Änderung wurde erfolgreich umgesetzt.');
  await expect(page.getByRole('button', { name: 'Änderung freigeben' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.decisionWrites).toHaveLength(0);
  expect(fixture.requests()[0]).toMatchObject({
    schemaVersion: 2,
    version: 2,
    internalParticipants: 3,
    status: 'Confirmed',
  });
});

test('Conference Manager separates Services and Catering business settings through CSRF contract', async ({ page }, testInfo) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await expect(page.locator('#viewTitle')).toBeFocused();

  await page.getByRole('button', { name: 'Services & Ausstattung' }).click();
  await expect(page.getByRole('heading', { name: 'Services & Ausstattung', exact: true })).toBeVisible();
  const serviceBulk = page.locator('[data-tenant-bulk-transfer]');
  await expect(serviceBulk.locator('option')).toHaveCount(2);
  expect(await serviceBulk.locator('option').evaluateAll((options) => options.map(({ value }) => value)))
    .toEqual(['services', 'equipment']);
  await attachCustomerScreenEvidence(page, testInfo, { screen: '18', state: 'owned-services-and-equipment', roles: ['employee', 'conference_manager'] });
  await page.locator('[data-add-catalogue-entry="services"]').click();
  await page.locator('[data-add-catalogue-entry="equipment"]').click();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(1);

  await page.getByRole('button', { name: 'Catering', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Catering', exact: true })).toBeVisible();
  const cateringBulk = page.locator('[data-manager-business-settings-root] [data-tenant-bulk-transfer]');
  await expect(cateringBulk.locator('option')).toHaveCount(2);
  expect(await cateringBulk.locator('option').evaluateAll((options) => options.map(({ value }) => value)))
    .toEqual(['catering-items', 'catering-packages']);
  await page.locator('[data-add-catalogue-entry="cateringItems"]').click();
  await page.locator('[data-add-catalogue-entry="cateringPackages"]').click();
  await page.locator('[data-catalogue-entry-id="package-coffee"]').locator('..').locator(':scope > summary').click();
  await page.locator('[data-add-catalogue-variant="package-coffee"]').click();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '19', state: 'expanded-package-and-variant-draft', roles: ['employee', 'conference_manager'] });
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(2);

  const servicesSaved = fixture.catalogueWrites[0].body.catalogue;
  expect(servicesSaved.services.map((entry) => entry.id)).toContain('services-1');
  expect(servicesSaved.equipment.map((entry) => entry.id)).toContain('equipment-1');
  const cateringSaved = fixture.catalogueWrites[1].body.catalogue;
  expect(cateringSaved.cateringItems.map((entry) => entry.id)).toContain('cateringItems-1');
  expect(cateringSaved.cateringPackages.map((entry) => entry.id)).toContain('cateringPackages-1');
  expect(cateringSaved.cateringPackages.find((entry) => entry.id === 'package-coffee').variants)
    .toMatchObject([{ id: 'package-coffee-variant-1', price: { currency: 'EUR' } }]);
  expect(fixture.catalogueWrites.every((write) => write.csrf === CSRF_TOKEN)).toBe(true);
  expect(fixture.catalogueWrites[1].body).not.toHaveProperty('tenantId');
  await expect(page.getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '19', state: 'after-confirmed-catalogue-save', roles: ['employee', 'conference_manager'] });
});

test('Conference Manager edits normal Room prices with Rooms and validates Catering names', async ({ page }) => {
  const initialCatalogue = structuredClone(catalogueSettingsPayload().catalogue);
  initialCatalogue.roomPrices = [];
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    catalogueSettings: initialCatalogue,
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();

  const amount = page.locator('#manager-room-price-amount-0');
  await expect(amount).toHaveValue('');
  await expect(amount).not.toHaveAttribute('required');
  await amount.fill('12.50');
  await page.getByRole('button', { name: 'Raumpreis speichern', exact: true }).first().click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
  expect(fixture.catalogueWrites[0].body.catalogue.roomPrices).toEqual([{
    roomId: 'room-a', price: { amountMinor: 1250, currency: 'EUR' },
  }]);

  await page.getByRole('button', { name: 'Catering', exact: true }).click();
  const catalogueName = page.locator('#manager-catalogue-cateringItems-item-coffee-name');
  const catalogueNameError = page.locator('#manager-catalogue-cateringItems-item-coffee-name-error');
  await catalogueName.fill('   ');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(catalogueName).toBeFocused();
  await expect(catalogueName).toHaveAttribute('aria-invalid', 'true');
  await expect(catalogueNameError).toHaveText('Bitte geben Sie einen Namen ein.');
  await catalogueName.fill('Espresso');
  await expect(catalogueName).not.toHaveAttribute('aria-invalid');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(2);
  expect(fixture.catalogueWrites[1].body.catalogue.cateringItems)
    .toMatchObject([{ id: 'item-coffee', name: 'Espresso' }]);
});

test('Conference Manager updates complete Room business snapshots and surfaces revision conflicts', async ({ page }) => {
  const equipmentId = '8b35e8b7-9132-4d7b-98c5-ecffdef4bb98';
  const unavailableEquipmentId = '90c891b7-fc17-46d0-8cdf-01938589f233';
  const initialLocations = locationSettingsPayload().locations;
  initialLocations.configuration.rooms[0].equipment = [equipmentId, unavailableEquipmentId, 'Whiteboard'];
  const initialCatalogue = structuredClone(catalogueSettingsPayload().catalogue);
  initialCatalogue.equipment = [{
    id: equipmentId,
    name: 'Display 86 Zoll',
    description: null,
    price: { amountMinor: 0, currency: 'EUR' },
    active: true,
    order: 1,
    siteIds: [],
    roomIds: [],
  }];
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    locations: initialLocations,
    catalogueSettings: initialCatalogue,
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await expect(page.locator('#viewTitle')).toBeFocused();

  const room = page.locator('[data-manager-room-id="room-a"]');
  await expect(room).toBeVisible();
  const equipment = room.locator('#manager-room-equipment-0');
  await expect(equipment).toBeVisible();
  const equipmentOptions = await equipment.locator('option').evaluateAll((options) => options.map((option) => ({
    value: option.value,
    label: option.textContent.trim(),
    selected: option.selected,
  })));
  expect(equipmentOptions.map(({ label }) => label)).toContain('Display 86 Zoll');
  expect(equipmentOptions.map(({ label }) => label)).toContain('Nicht verfügbare gespeicherte Verknüpfung 1');
  expect(equipmentOptions.map(({ label }) => label)).toContain('Whiteboard');
  expect(equipmentOptions.map(({ label }) => label)).not.toContain(unavailableEquipmentId);
  expect(equipmentOptions.filter(({ selected }) => selected).map(({ value }) => value))
    .toEqual([equipmentId, unavailableEquipmentId, 'Whiteboard']);
  expect(await page.locator('[data-tenant-bulk-transfer] option').evaluateAll((options) => (
    options.map(({ value }) => value)
  ))).toEqual(['rooms']);
  const roomName = room.locator('#manager-room-name-0');
  const roomNameError = room.locator('#manager-room-name-0-error');
  await roomName.fill('   ');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect(fixture.locationWrites).toHaveLength(0);
  await expect(roomName).toBeFocused();
  await expect(roomName).toHaveAttribute('aria-invalid', 'true');
  await expect(roomName).toHaveAttribute('aria-describedby', 'manager-room-name-0-error');
  await expect(roomNameError).toHaveText('Bitte geben Sie einen Raumnamen ein.');

  await roomName.fill('Executive Room');
  await expect(roomName).not.toHaveAttribute('aria-invalid');
  await expect(roomNameError).toBeEmpty();
  await room.locator('#manager-room-capacity-0').fill('16');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('Business-Einstellungen wurden gespeichert.');
  await expect(page.locator('#viewTitle')).toBeFocused();

  expect(fixture.locationWrites).toHaveLength(1);
  expect(fixture.locationWrites[0]).toMatchObject({
    csrf: CSRF_TOKEN,
    body: {
      schemaVersion: 3,
      expectedRevision: 1,
      configuration: {
        sites: [{
          id: 'berlin',
          name: 'Berlin',
          active: true,
          timeZone: 'Europe/Berlin',
          address: null,
        }],
        rooms: [{
          id: 'room-a',
          siteId: 'berlin',
          name: 'Executive Room',
          capacity: 16,
          active: true,
          floor: '1',
          equipment: [equipmentId, unavailableEquipmentId, 'Whiteboard'],
        }],
      },
    },
  });
  expect(fixture.locationWrites[0].body).not.toHaveProperty('providerContext');

  await equipment.selectOption([{ value: equipmentId }, { value: 'Whiteboard' }]);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.locationWrites.length).toBe(2);
  expect(fixture.locationWrites[1].body.configuration.rooms[0].equipment)
    .toEqual([equipmentId, 'Whiteboard']);

  const conflictFixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    locationSaveError: { currentRevision: 2 },
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await page.locator('#manager-room-name-0').fill('Conflicting Room');
  const save = page.getByRole('button', { name: 'Speichern', exact: true });
  await save.click();
  await expect(page.locator('#toast')).toContainText('zwischenzeitlich geändert');
  await expect(save).toBeEnabled();
  expect(conflictFixture.locationWrites).toHaveLength(1);
});

test('H-034 Conference Manager uploads a private Room floorplan and attaches it by Locations revision', async ({ page }, testInfo) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();

  const room = page.locator('[data-manager-room-id="room-a"]');
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAD91JpzAAAAFElEQVR42mP4z8DAwMDAxAADCBYAOx0BA8VudC8AAAAASUVORK5CYII=',
    'base64',
  );
  await room.getByLabel('Grundrissdatei (PNG, JPEG oder WebP; bis 2 MiB)').setInputFiles({
    name: 'room-a-floorplan.png',
    mimeType: 'image/png',
    buffer: bytes,
  });
  await room.getByRole('button', { name: 'Grundriss hochladen' }).click();

  await expect(page.locator('#toast')).toContainText('Raumbild gespeichert.');
  expect(fixture.roomMediaUploads).toHaveLength(1);
  expect(fixture.roomMediaUploads[0]).toMatchObject({
    roomId: 'room-a',
    csrf: CSRF_TOKEN,
    contentType: 'image/png',
  });
  // Playwright/WebKit does not expose a native File request through postDataBuffer().
  // The API-client unit contract proves the exact File body; this browser contract
  // proves that both engines submit the bounded media request and attach its result.
  if (testInfo.project.name === 'webkit-mobile') {
    expect(fixture.roomMediaUploads[0].bytes).toBeNull();
  } else {
    expect(fixture.roomMediaUploads[0].bytes).toEqual(bytes);
  }
  expect(fixture.locationWrites).toHaveLength(1);
  expect(fixture.locationWrites[0].body).toMatchObject({
    schemaVersion: 3,
    expectedRevision: 1,
    configuration: {
      rooms: [{
        id: 'room-a',
        floorplanAssetId: '11111111-1111-4111-8111-111111111111',
        mediaAssetIds: [],
      }],
    },
  });
});

test('CO-306 pending Catalogue save blocks navigation until its result is settled', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    holdCatalogueSave: true,
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await page.getByRole('button', { name: 'Catering', exact: true }).click();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
  await page.locator('[data-view="welcome"]').click();
  await expect(page.locator('[data-manager-business-settings-root]')).toBeVisible();
  await expect(page.locator('#welcomeHeading')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/tenant/settings/catalogue'
    && value.request().method() === 'PUT'
  ));
  fixture.releaseCatalogueSave();
  await response;
  await expect(page.getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
  await page.locator('[data-view="welcome"]').click();
  await expect(page.locator('#welcomeHeading')).toBeVisible();
  await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
});

test('stale asynchronous Manager render cannot write its settings card into a later view', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('#welcomeHeading')).toBeVisible();
  const releaseManagerRead = fixture.holdNextRequestRead();

  await page.locator('[data-view="manager"]').click();
  await expect(page.locator('[data-manager-operational-root]')).toContainText('Daten werden geladen');
  await page.locator('[data-view="welcome"]').click();
  releaseManagerRead();

  await expect(page.locator('#welcomeHeading')).toBeVisible();
  await expect(page.locator('[data-manager-workspace-root]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Business-Einstellungen' })).toHaveCount(0);
});

test('Employee request refresh keeps the newest response when an older response settles last', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  const original = {
    ...confirmedRequestFixture(),
    status: 'Submitted',
  };
  fixture.requests().push(original);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await expect(page.getByText('Status: Zur Prüfung')).toBeVisible();

  const releaseOlderRead = fixture.holdNextRequestRead();
  fixture.replaceRequests([{
    ...original,
    version: 2,
    status: 'Change Requested',
    statusReason: 'Newest response',
    updatedAt: '2026-08-26T12:00:00.000Z',
  }]);
  const olderResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.request().method() === 'GET'
  ));
  const refresh = page.getByRole('button', { name: 'Aktualisieren' });
  await refresh.focus();
  await refresh.evaluate((control) => {
    control.click();
    control.click();
  });

  await expect(page.getByText('Status: Änderung angefordert')).toBeVisible();
  await expect(page.getByText('Newest response')).toBeVisible();
  await expect(refresh).toBeFocused();
  const navigation = page.locator('[data-view="welcome"]');
  await navigation.focus();
  releaseOlderRead();
  await olderResponse;
  await expect(page.getByText('Status: Änderung angefordert')).toBeVisible();
  await expect(page.getByText('Newest response')).toBeVisible();
  await expect(page.getByText('Status: Zur Prüfung')).toHaveCount(0);
  await expect(navigation).toBeFocused();
});

test('EMP-10 Employee keeps the last committed projection interactive after a harmless refresh outage', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
  await expect(card.getByRole('button', { name: 'Gästeinformationen' })).toBeEnabled();

  fixture.failNextRequestRead(503);
  await page.getByRole('button', { name: 'Aktualisieren' }).click();

  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Gästeinformationen' })).toBeEnabled();
  await expect(card.getByRole('button', { name: 'Drucken / Als PDF speichern' })).toBeEnabled();
  await expect(page.locator('#toast')).toContainText(
    'Die Produktionsdaten konnten nicht sicher geladen werden.',
  );
});

for (const [status, message] of [
  [401, 'Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.'],
  [403, 'Sie sind für diese Aktion nicht berechtigt.'],
]) {
  test(`Employee refresh ${status} clears Requests, Guest, Print and mutation authority`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      requestRoomContextSchemaVersion: 3,
      requestRoomContext: {
        locationsRevision: 1,
        room: {
          id: 'room-a', siteId: 'berlin', name: 'Room A', capacity: 12, active: true,
          floor: null, accessibility: [], floorplanAssetId: null, mediaAssetIds: [],
        },
        site: { id: 'berlin', name: 'Berlin', active: true, timeZone: 'Europe/Berlin' },
        guestPresentation: null,
      },
    });
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').click();

    await page.getByRole('button', { name: 'Gästeinformationen' }).click();
    const guestDialog = page.getByRole('dialog', { name: /Willkommen/ });
    await expect(guestDialog).toBeVisible();
    const popupPromise = page.waitForEvent('popup');
    await guestDialog.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
    const popup = await popupPromise;
    await expect(popup.locator('body')).toContainText('Room A · 12');

    fixture.failNextRequestRead(status);
    await page.getByRole('button', { name: 'Aktualisieren' }).evaluate((control) => control.click());

    const authorityStatus = page.locator('[data-authority-invalid="true"]');
    await expect(authorityStatus).toHaveText(message);
    await expect(authorityStatus).toBeFocused();
    await expect(page.locator('[data-production-request-id]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Gästeinformationen' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Drucken / Als PDF speichern' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toHaveCount(0);
    await expect(guestDialog).toHaveCount(0);
    await expect(page.locator('dialog:not([data-inactivity-lock="true"])')).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
    await expect.poll(() => popup.isClosed()).toBe(true);
    expect(fixture.writes).toHaveLength(0);
  });
}

for (const [status, message] of [
  [401, 'Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.'],
  [403, 'Sie sind für diese Aktion nicht berechtigt.'],
]) {
  test(`Conference Manager refresh ${status} closes an open History dialog and clears authority`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      roles: ['employee', 'conference_manager'],
    });
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('button', { name: 'Verlauf' }).click();
    const historyDialog = page.getByRole('dialog', { name: 'Verlauf' });
    await expect(historyDialog).toBeVisible();

    fixture.failNextRequestRead(status);
    await page.getByRole('button', { name: 'Aktualisieren' }).evaluate((control) => control.click());

    const authorityStatus = page.locator('[data-authority-invalid="true"]');
    await expect(authorityStatus).toHaveText(message);
    await expect(authorityStatus).toBeFocused();
    await expect(historyDialog).toHaveCount(0);
    await expect(page.locator('[data-production-request-id]')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
  });
}

test('Conference Manager History 401 invalidates instead of showing a stale toast', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.route(new RegExp(`/api/v1/requests/${REQUEST_ID}/history(?:\\?.*)?$`), async (route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', requestId: API_REQUEST_ID } }),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();

  await page.getByRole('button', { name: 'Verlauf' }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Verlauf' })).toHaveCount(0);
  await expect(page.locator('#toast')).toBeEmpty();
});

test('Conference Manager proposal 403 closes the editor and invalidates mutation authority', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChangeProposalError: { status: 403, code: 'FORBIDDEN' },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' });
  await dialog.locator(`#changeInternal-${REQUEST_ID}`).fill('3');

  await dialog.getByRole('button', { name: 'Änderung einreichen' }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
  await expect(authorityStatus).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-production-request-id]')).toHaveCount(0);
  expect(fixture.writes).toHaveLength(1);
});

test('Conference Manager report 403 clears the complete projection instead of rendering inline data', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.route(/\/api\/v1\/application\/reports\/requests(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 403,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();

  await page.getByRole('tab', { name: 'Reports' }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.locator('[data-report-content]')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
});

test('Conference Manager transition 401 closes its confirmation and rejects stale completion', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    transitionError: { status: 401, code: 'UNAUTHENTICATED' },
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Anfrage stornieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Anfrage wirklich stornieren?' });

  await dialog.getByRole('button', { name: 'Anfrage stornieren' }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.');
  await expect(authorityStatus).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-production-request-id]')).toHaveCount(0);
  expect(fixture.writes).toHaveLength(1);
});

for (const [status, message] of [
  [401, 'Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.'],
  [403, 'Sie sind für diese Aktion nicht berechtigt.'],
]) {
  test(`application Notification refresh ${status} clears global profile, dialogs and detached prints`, async ({ page }) => {
    await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await expect(page.locator('#welcomeHeading')).toBeVisible();

    const popupPromise = page.waitForEvent('popup');
    await page.evaluate(async () => {
      const { openDetachedPrintWindow, waitForDetachedPrintDocument } = await import('/src/shared/detached-print-window.js');
      const popup = openDetachedPrintWindow();
      await waitForDetachedPrintDocument(popup);
      popup.document.body.textContent = 'authority-bound print';
    });
    const popup = await popupPromise;
    await expect(popup.locator('body')).toHaveText('authority-bound print');

    let releaseFailure;
    let markStarted;
    const failureGate = new Promise((resolve) => { releaseFailure = resolve; });
    const failureStarted = new Promise((resolve) => { markStarted = resolve; });
    await page.route(/\/api\/v1\/application\/notifications$/, async (route) => {
      markStarted();
      await failureGate;
      await route.fulfill({
        status,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          error: {
            code: status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN',
            requestId: API_REQUEST_ID,
          },
        }),
      });
    });

    await page.locator('[data-view="welcome"]').click();
    await failureStarted;
    await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
    const profileDialog = page.getByRole('dialog', { name: 'Profil' });
    await expect(profileDialog).toBeVisible();
    releaseFailure();

    const authorityStatus = page.locator('[data-authority-invalid="true"]');
    await expect(authorityStatus).toHaveText(message);
    await expect(authorityStatus).toBeFocused();
    await expect(profileDialog).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
    await expect(page.locator('[data-production-request-id]')).toHaveCount(0);
    await expect.poll(() => popup.isClosed()).toBe(true);
  });
}

test('a harmless Notification refresh outage keeps the authenticated Welcome projection', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.route(/\/api\/v1\/application\/notifications$/, async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', requestId: API_REQUEST_ID } }),
    });
  });

  await page.locator('[data-view="welcome"]').click();

  await expect(page.locator('#welcomeHeading')).toBeVisible();
  await expect(page.locator('[data-authority-invalid="true"]')).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button[aria-haspopup="dialog"]')).toBeVisible();
});

test('profile logout 403 closes the dialog and clears global authority', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.route(/\/api\/v1\/session$/, async (route) => {
    if (route.request().method() !== 'DELETE') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 403,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
    });
  });

  await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
  const profileDialog = page.getByRole('dialog', { name: 'Profil' });
  await profileDialog.getByRole('button', { name: 'Abmelden', exact: true }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
  await expect(authorityStatus).toBeFocused();
  await expect(profileDialog).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
  await expect(page.locator('#toast')).toBeEmpty();
});

test('a held Welcome Notification 401 invalidates a newer Request view globally', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  let releaseFailure;
  let markStarted;
  const failureGate = new Promise((resolve) => { releaseFailure = resolve; });
  const failureStarted = new Promise((resolve) => { markStarted = resolve; });
  await page.route(/\/api\/v1\/application\/notifications$/, async (route) => {
    markStarted();
    await failureGate;
    await route.fulfill({
      status: 401,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', requestId: API_REQUEST_ID } }),
    });
  });

  await page.locator('[data-view="welcome"]').click();
  await failureStarted;
  await page.locator('[data-view="requests"]').click();
  releaseFailure();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.getByRole('button', { name: 'Aktualisieren' })).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
});

test('Manager Business Settings load 401 invalidates the global shell instead of retaining Retry authority', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.route(/\/api\/v1\/tenant\/settings\/locations(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 401,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', requestId: API_REQUEST_ID } }),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();

  await page.getByRole('tab', { name: 'Administration' }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Erneut versuchen' })).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
});

test('Manager Business Settings save 403 clears forms, cockpit and cached shell authority', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await expect(page.locator('#manager-room-name-0')).toBeVisible();
  await page.route(/\/api\/v1\/tenant\/settings\/locations$/, async (route) => {
    if (route.request().method() !== 'PUT') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 403,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
    });
  });

  await page.locator('#manager-room-name-0').fill('Must not remain editable');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
  await expect(page.locator('.manager-surface')).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
  await expect(page.locator('#toast')).toBeEmpty();
});

for (const detach of ['authority invalidation', 'inactivity lock']) {
  test(`detached Manager Business Settings save 403 remains fail-closed after ${detach}`, async ({ page }) => {
    await installProductionApplicationFixture(page, {
      roles: ['employee', 'conference_manager'],
    });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration' }).click();
    await expect(page.locator('#manager-room-name-0')).toBeVisible();
    let releaseFailure;
    let markStarted;
    const failureGate = new Promise((resolve) => { releaseFailure = resolve; });
    const failureStarted = new Promise((resolve) => { markStarted = resolve; });
    await page.route(/\/api\/v1\/tenant\/settings\/locations$/, async (route) => {
      if (route.request().method() !== 'PUT') {
        await route.fallback();
        return;
      }
      markStarted();
      await failureGate;
      await route.fulfill({
        status: 403,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
      });
    });

    const form = page.locator('[data-manager-business-settings-root] form');
    await form.getByRole('button', { name: 'Speichern', exact: true }).click();
    await failureStarted;
    await page.locator('[data-view="welcome"]').click();
    await expect(page.locator('#welcomeHeading')).toHaveCount(0);
    await expect(form).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('[data-view="manager"]')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const authorityStatus = page.locator('[data-authority-invalid="true"]');
    let previousAuthorityStatus;
    if (detach === 'authority invalidation') {
      await page.route(/\/api\/v1\/session$/, async (route) => {
        if (route.request().method() !== 'DELETE') {
          await route.fallback();
          return;
        }
        await route.fulfill({
          status: 403,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
        });
      });
      await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
      await page.getByRole('dialog', { name: 'Profil' }).getByRole('button', { name: 'Abmelden', exact: true }).click();
      await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
      await expect(authorityStatus).toBeFocused();
      previousAuthorityStatus = await authorityStatus.elementHandle();
    } else {
      await lockProductionApplication(page);
    }
    await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
    await expect(page.locator('.manager-surface')).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);

    const failureResponse = page.waitForResponse((response) => (
      new URL(response.url()).pathname === '/api/v1/tenant/settings/locations'
      && response.request().method() === 'PUT'
    ));
    releaseFailure();
    const response = await failureResponse;
    expect(response.status()).toBe(403);
    await response.finished();

    if (previousAuthorityStatus) {
      // Replacing the first status proves that the detached write still reaches
      // the shared authority boundary instead of returning as merely stale.
      await expect.poll(() => previousAuthorityStatus.evaluate((node) => node.isConnected)).toBe(false);
      await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
      await expect(authorityStatus).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } else {
      const lock = page.locator('dialog[data-inactivity-lock="true"]');
      await expect(page.locator('html')).toHaveAttribute('data-session-locked', 'true');
      await expect(lock).toBeVisible();
      await expect(lock.getByRole('button', { name: 'Sitzung prüfen und entsperren' })).toBeFocused();
      await expect(page.locator('dialog:not([data-inactivity-lock="true"])')).toHaveCount(0);
      await expect(page.locator('#app')).toBeEmpty();
    }
    await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
    await expect(page.locator('.manager-surface')).toHaveCount(0);
    await expect(page.locator('#welcomeHeading')).toHaveCount(0);
    await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
    await expect(page.locator('#toast')).toBeEmpty();
    await expect(page.locator('#statusRegion')).toBeEmpty();
    await expect(page.locator('#alertRegion')).toBeEmpty();
  });
}

test('detached Tenant Admin load 401 invalidates every privileged shell surface', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'tenant_admin'],
  });
  let releaseFailure;
  let markStarted;
  const failureGate = new Promise((resolve) => { releaseFailure = resolve; });
  const failureStarted = new Promise((resolve) => { markStarted = resolve; });
  await page.route(/\/api\/v1\/tenant\/settings\/organization$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    markStarted();
    await failureGate;
    await route.fulfill({
      status: 401,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', requestId: API_REQUEST_ID } }),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="tenantAdmin"]').click();
  await page.locator('[data-tenant-admin-section="organization"]').click();
  await failureStarted;
  await page.locator('[data-view="welcome"]').click();
  releaseFailure();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.locator('[data-tenant-admin-shell]')).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
});

test('detached Tenant Admin save 403 cannot preserve Locations or Welcome authority', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'tenant_admin'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="tenantAdmin"]').click();
  await page.locator('[data-tenant-admin-section="locations"]').click();
  await expect(page.locator('[data-tenant-settings-form="locations-technical"]')).toBeVisible();
  let releaseFailure;
  let markStarted;
  const failureGate = new Promise((resolve) => { releaseFailure = resolve; });
  const failureStarted = new Promise((resolve) => { markStarted = resolve; });
  await page.route(/\/api\/v1\/tenant\/settings\/locations$/, async (route) => {
    if (route.request().method() !== 'PUT') {
      await route.fallback();
      return;
    }
    markStarted();
    await failureGate;
    await route.fulfill({
      status: 403,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ error: { code: 'FORBIDDEN', requestId: API_REQUEST_ID } }),
    });
  });

  await page.locator('[data-tenant-settings-form="locations-technical"]')
    .getByRole('button', { name: 'Änderungen speichern', exact: true }).click();
  await failureStarted;
  await page.locator('[data-view="welcome"]').click();
  releaseFailure();

  const authorityStatus = page.locator('[data-authority-invalid="true"]');
  await expect(authorityStatus).toHaveText('Sie sind für diese Aktion nicht berechtigt.');
  await expect(authorityStatus).toBeFocused();
  await expect(page.locator('[data-tenant-settings-form]')).toHaveCount(0);
  await expect(page.locator('#welcomeHeading')).toHaveCount(0);
  await expect(page.locator('#primaryNavigation button')).toHaveCount(0);
});

test('Employee held Room context preparation cannot open a stale dialog after refresh', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { holdRoomContext: true });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  await page.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  await expect.poll(() => fixture.roomContextReads.length).toBe(1);
  const releaseRefresh = fixture.holdNextRequestRead();
  const refreshStarted = page.waitForRequest((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.method() === 'GET'
  ));
  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await refreshStarted;

  const contextResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/room-context`
  ));
  fixture.releaseRoomContext();
  await contextResponse;
  await expect(page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' })).toHaveCount(0);
  const refreshResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.request().method() === 'GET'
  ));
  releaseRefresh();
  await refreshResponse;
  await expect(page.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
  expect(fixture.writes).toHaveLength(0);
});

const HISTORY_SURFACES = Object.freeze([
  {
    capability: 'Employee',
    roles: ['employee'],
    view: 'requests',
  },
  {
    capability: 'Conference Manager',
    roles: ['employee', 'conference_manager'],
    view: 'manager',
  },
]);

HISTORY_SURFACES.forEach(({ capability, roles, view }) => {
  test(`${capability} stale request history cannot open after a newer refresh starts`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      roles,
      holdRequestHistory: true,
    });
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator(`[data-view="${view}"]`).click();
    await page.getByRole('button', { name: 'Verlauf' }).click();
    await expect.poll(() => fixture.requestHistoryReads.length).toBe(1);

    const releaseRefresh = fixture.holdNextRequestRead();
    const refreshStarted = page.waitForRequest((value) => (
      new URL(value.url()).pathname === '/api/v1/application/requests'
      && value.method() === 'GET'
    ));
    await page.getByRole('button', { name: 'Aktualisieren' }).click();
    await refreshStarted;

    const historyResponse = page.waitForResponse((value) => (
      new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/history`
    ));
    fixture.releaseRequestHistory();
    await historyResponse;
    await expect(page.getByRole('dialog', { name: 'Verlauf' })).toHaveCount(0);
    await expect(page.getByText('Status geändert')).toHaveCount(0);

    const refreshResponse = page.waitForResponse((value) => (
      new URL(value.url()).pathname === '/api/v1/application/requests'
      && value.request().method() === 'GET'
    ));
    releaseRefresh();
    await refreshResponse;
    await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeVisible();
  });
});

HISTORY_SURFACES.forEach(({ capability, roles, view }) => {
  test(`${capability} delayed request history stays hidden after inactivity lock`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      roles,
      holdRequestHistory: true,
    });
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator(`[data-view="${view}"]`).click();
    await page.getByRole('button', { name: 'Verlauf' }).click();
    await expect.poll(() => fixture.requestHistoryReads.length).toBe(1);
    await lockProductionApplication(page);

    const response = page.waitForResponse((value) => (
      new URL(value.url()).pathname === `/api/v1/requests/${REQUEST_ID}/history`
    ));
    fixture.releaseRequestHistory();
    await response;
    await expect(page.locator('dialog:not([data-inactivity-lock="true"])')).toHaveCount(0);
    await expect(page.getByText('Status geändert')).toHaveCount(0);
    await expect(page.locator('#app')).toBeEmpty();
  });
});

test('REG-05 inactivity lock clears and closes every detached print surface', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="requests"]').click();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Drucken / Als PDF speichern' }).click();
  const popup = await popupPromise;
  await expect(popup.locator('body')).toContainText('Room A · 12');

  await lockProductionApplication(page);

  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page.locator('#app')).toBeEmpty();
});

test('inactivity lock closes overlays and rejects stale shell or feature renders', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[aria-haspopup="dialog"]').click();
  await expect(page.getByRole('dialog')).toContainText('Profil');

  await page.evaluate(async () => {
    const channel = new BroadcastChannel('conference-manager-customer-session-lock-v1');
    channel.postMessage({ type: 'lock' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    channel.close();
  });

  const lock = page.locator('dialog[data-inactivity-lock="true"]');
  await expect(page.locator('html')).toHaveAttribute('data-session-locked', 'true');
  await expect(lock).toBeVisible();
  await expect(lock).toHaveAttribute('open', '');
  await expect(page.getByText('Profil')).toHaveCount(0);

  await page.evaluate(() => {
    window.dispatchEvent(new Event('conference-language-changed'));
    const stale = document.createElement('button');
    stale.dataset.stalePrivilegedAction = 'true';
    stale.textContent = 'stale';
    document.getElementById('app').appendChild(stale);
    document.querySelector('dialog[data-inactivity-lock="true"]').remove();
  });

  await expect(page.locator('[data-stale-privileged-action]')).toHaveCount(0);
  await expect(page.locator('#primaryNavigation')).toBeEmpty();
  await expect(page.locator('#app')).toBeEmpty();
  await expect(lock).toBeVisible();
  await expect(lock).toHaveAttribute('open', '');
});

test('stale Manager report feedback is suppressed once a newer refresh starts', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    holdReport: true,
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect.poll(() => fixture.reportReads.length).toBe(1);

  const releaseRefresh = fixture.holdNextRequestRead();
  const refreshStarted = page.waitForRequest((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.method() === 'GET'
  ));
  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await refreshStarted;

  const reportResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/reports/requests'
  ));
  fixture.releaseReport();
  await reportResponse;
  await expect(page.locator('#toast')).toBeEmpty();
  await expect(page.locator('#statusRegion')).toBeEmpty();

  const refreshResponse = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/requests'
    && value.request().method() === 'GET'
  ));
  releaseRefresh();
  await refreshResponse;
  await expect(page.getByRole('tabpanel')).toContainText('Raumauslastung');
  await expect(page.locator('#toast')).toBeEmpty();
});

test('inactivity lock suppresses delayed Manager report feedback and clears live regions', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    holdReport: true,
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect.poll(() => fixture.reportReads.length).toBe(1);

  await page.evaluate(async () => {
    const channel = new BroadcastChannel('conference-manager-customer-session-lock-v1');
    channel.postMessage({ type: 'lock' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    channel.close();
  });
  await expect(page.locator('html')).toHaveAttribute('data-session-locked', 'true');

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname === '/api/v1/application/reports/requests'
  ));
  fixture.releaseReport();
  await response;
  await expect(page.locator('#toast')).toBeEmpty();
  await expect(page.locator('#statusRegion')).toBeEmpty();
  await expect(page.locator('#alertRegion')).toBeEmpty();
});

for (const language of ['de', 'en']) {
  test(`CO-299: Conference Manager resumes the same applying change in ${language}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, {
      roles: ['employee', 'conference_manager'],
      bookingChange: bookingChangeFixture('applying'), holdBookingDecision: true,
    });
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    const resume = page.getByRole('button', {
      name: language === 'de' ? 'Umsetzung fortsetzen' : 'Resume change', exact: true,
    });
    await expect(resume).toBeEnabled();
    await resume.focus();
    await expect(resume).toBeFocused();
    await resume.press('Enter');
    await expect.poll(() => fixture.decisionWrites.length).toBe(1);
    await expect(resume).toBeDisabled();
    await page.getByRole('button', { name: language === 'de' ? 'Aktualisieren' : 'Refresh', exact: true }).click();
    await expect(resume).toBeDisabled();
    expect(fixture.decisionWrites).toHaveLength(1);
    expect(fixture.decisionWrites[0].body).toEqual({ decision: 'approve' });
    expect(fixture.decisionWrites[0].csrf).toBeTruthy();
    fixture.releaseBookingDecision();
    await expect(resume).toHaveCount(0);
    await expect(page.locator('#toast')).toContainText(language === 'de'
      ? 'Die Änderung wurde erfolgreich umgesetzt.' : 'The change was applied successfully.');
    expect(fixture.decisionWrites).toHaveLength(1);
  });
}

test('Conference Manager keeps applying proposals visible but fail-closed', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChange: bookingChangeFixture('applying'),
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();

  await expect(page.getByText('Umsetzung läuft')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Änderung freigeben' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Änderung ablehnen' })).toHaveCount(0);
});

test('Conference Manager serializes a booking-change decision across refreshes', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChange: bookingChangeFixture(),
    holdBookingDecision: true,
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Änderung freigeben' }).click();
  await expect.poll(() => fixture.decisionWrites.length).toBe(1);

  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(page.getByRole('button', { name: 'Änderung freigeben' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Änderung ablehnen' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Anfrage stornieren' })).toBeDisabled();
  expect(fixture.decisionWrites).toHaveLength(1);

  fixture.releaseBookingDecision();
  await expect(page.locator('#toast')).toContainText('Die Änderung wurde erfolgreich umgesetzt.');
  expect(fixture.decisionWrites).toHaveLength(1);
});

test('Conference Manager settles an applying booking-change decision after an intervening refresh', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
    bookingChange: bookingChangeFixture(),
    holdBookingDecision: true,
    showApplyingDuringBookingDecision: true,
  });
  fixture.requests().push(confirmedRequestFixture());
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('button', { name: 'Änderung freigeben' }).click();
  await expect.poll(() => fixture.decisionWrites.length).toBe(1);

  await page.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(page.getByText('Umsetzung läuft')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Änderung freigeben' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Änderung ablehnen' })).toHaveCount(0);

  const response = page.waitForResponse((value) => (
    new URL(value.url()).pathname
      === `/api/v1/requests/${REQUEST_ID}/booking-change/33333333-3333-4333-8333-333333333333/decision`
  ));
  fixture.releaseBookingDecision();
  await response;

  await expect(page.locator('#toast')).toContainText('Die Änderung wurde erfolgreich umgesetzt.');
  await expect(page.getByText('Umsetzung läuft')).toHaveCount(0);
  await expect(page.getByText('3 Teilnehmende')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
  expect(fixture.decisionWrites).toHaveLength(1);
});

test('Conference Manager reason validation is accessible and restores focus after refresh', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'],
  });
  fixture.requests().push({
    id: REQUEST_ID,
    roomId: 'room-a',
    status: 'Submitted',
    statusReason: null,
    startsAt: '2026-09-15T07:00:00.000Z',
    endsAt: '2026-09-15T08:00:00.000Z',
    internalParticipants: 2,
    externalParticipants: 0,
    statusChangedAt: '2026-08-25T20:00:00.000Z',
    updatedAt: '2026-08-25T20:00:00.000Z',
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"] dd`)
    .filter({ hasText: /15\.09\.2026, 09:00/ })).toBeVisible();
  await expect(page.getByText('2026-09-15T07:00:00.000Z')).toHaveCount(0);
  await page.getByRole('button', { name: 'Änderung anfordern' }).click();
  const dialog = page.getByRole('dialog');
  const reason = dialog.getByLabel('Begründung');

  await dialog.getByRole('button', { name: 'Änderung anfordern' }).click();

  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert')).toHaveText('Für diese Aktion ist eine Begründung erforderlich.');
  await expect(reason).toBeFocused();
  await reason.fill('Bitte einen späteren Beginn wählen.');
  await expect(reason).not.toHaveAttribute('aria-invalid');
  await dialog.getByRole('button', { name: 'Änderung anfordern' }).click();

  await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();
  expect(fixture.writes.at(-1)).toMatchObject({
    csrf: CSRF_TOKEN,
    body: {
      transition: 'request_change',
      reason: 'Bitte einen späteren Beginn wählen.',
    },
  });
});

test('production bootstrap shows localized loading before the session contract resolves', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { holdSession: true });
  await page.goto(`${ORIGIN}/`);

  await expect(page.locator('#viewTitle')).toHaveText('Sichere Sitzung wird geladen');
  await expect(page.getByRole('status').filter({ hasText: 'Die serverseitige Microsoft-Sitzung wird geprüft.' })).toBeVisible();
  await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.app-shell')).toBeHidden();
  await expect(page.locator('#mainContent')).toHaveAttribute('aria-busy', 'true');

  fixture.releaseSession();
  await expect(page.locator('#viewTitle')).toHaveText('Willkommen, Demo.');
  await expect(page.locator('#mainContent')).not.toHaveAttribute('aria-busy');
  await expect(page.locator('[data-authentication-surface]')).toHaveCount(0);
  await expect(page.locator('.app-shell')).toBeVisible();
});

test('Tenant Admin without Conference Manager permission never receives Manager navigation', async ({ page }) => {
  await installProductionApplicationFixture(page, { roles: ['employee', 'tenant_admin'] });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('[data-view="tenantAdmin"]')).toBeVisible();
  await expect(page.locator('[data-view="manager"]')).toHaveCount(0);
  await expect(page.locator('[data-view="employee"]')).toBeVisible();

  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(noOverflow).toBe(true);
});

test('REG-02: direct Tenant Admin entry never loads Manager reports or Room prices and role loss clears the route', async ({ page }) => {
  await installProductionApplicationFixture(page, { roles: ['employee', 'tenant_admin'] });
  let effectiveRoles = ['employee', 'tenant_admin'];
  const managerReads = [];
  page.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'GET' && [
      '/api/v1/application/reports/requests',
      '/api/v1/tenant/settings/catalogue',
    ].includes(pathname)) managerReads.push(pathname);
  });
  await page.route(`${ORIGIN}/api/v1/session`, async (route) => {
    await route.fulfill({ json: sessionPayload(effectiveRoles) });
  });

  await page.goto(`${ORIGIN}/#tenant-admin/locations`);
  await expect(page.locator('[data-tenant-admin-section-content="locations"]')).toBeVisible();
  await expect(page.locator('[data-view="manager"]')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Reports' })).toHaveCount(0);
  await expect(page.locator('[data-report-content]')).toHaveCount(0);
  await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
  await expect(page.locator('#manager-room-price-amount-0')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-tenant-admin-section-content="locations"]')).toBeVisible();
  expect(managerReads).toEqual([]);

  effectiveRoles = ['employee', 'conference_manager'];
  await page.reload();
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(0);
  await expect(page.locator('[data-tenant-admin-shell]')).toHaveCount(0);
  await expect(page.locator('[data-view="manager"]')).toHaveCount(1);
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(managerReads).toEqual([]);
  await page.goto(`${ORIGIN}/#tenant-admin/locations`);
  await expect(page.locator('[data-tenant-admin-shell]')).toHaveCount(0);
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test('Tenant Admin bulk surfaces expose only owned types and apply a receipt-bound Room document', async ({ page }) => {
  const documentValue = { schemaVersion: 1, type: 'rooms', rows: [] };
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'tenant_admin'],
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="tenantAdmin"]').click();
  await expect(page.locator(
    '[data-tenant-admin-section="catalog"], [data-tenant-admin-section="catalogue"]',
  )).toHaveCount(0);

  await page.locator('[data-tenant-admin-section="locations"]').click();
  const locations = page.locator('[data-tenant-admin-section-content="locations"]');
  await expect(locations.locator('[data-tenant-settings-form="locations-technical"]')).toBeVisible();
  const locationsBulk = locations.locator('[data-tenant-bulk-transfer]');
  expect(await locationsBulk.locator('option').evaluateAll((options) => (
    options.map(({ value }) => value)
  ))).toEqual(['sites', 'rooms']);
  await locationsBulk.locator('select').selectOption('rooms');
  await locationsBulk.locator('input[type="file"]').setInputFiles({
    name: 'rooms.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '"id","siteId","name","description","capacity","active","floor","equipment","accessibility","serviceIds","cateringPackageIds","floorplanAssetId","mediaAssetIds"\r\n',
    ),
  });
  await locationsBulk.getByRole('button', { name: 'Datei prüfen' }).click();
  await expect(locationsBulk.getByRole('status')).toContainText('gültig und enthält Änderungen');
  const apply = locationsBulk.getByRole('button', { name: 'Geprüfte Änderungen anwenden' });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect.poll(() => fixture.bulkWrites.length).toBe(2);
  expect(fixture.bulkWrites).toEqual([
    {
      path: '/api/v1/tenant/settings/locations/bulk/rooms/validate',
      csrf: CSRF_TOKEN,
      body: { document: documentValue },
    },
    {
      path: '/api/v1/tenant/settings/locations/bulk/rooms/apply',
      csrf: CSRF_TOKEN,
      body: { receiptId: 'bulk-receipt-1', document: documentValue },
    },
  ]);

  await page.locator('[data-tenant-admin-section="cost-allocation"]').click();
  const costAllocation = page.locator('[data-tenant-admin-section-content="cost-allocation"]');
  await expect(costAllocation.locator('[data-tenant-settings-form="cost-allocation"]')).toBeVisible();
  expect(await costAllocation.locator('[data-tenant-bulk-transfer] option').evaluateAll((options) => (
    options.map(({ value }) => value)
  ))).toEqual([
    'cost-centers',
  ]);
  await expect(costAllocation.locator('[data-tenant-bulk-transfer]')).toHaveCount(1);
});

test('Production dual role exposes both independent workspaces and localized role identity', async ({ page }) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager', 'tenant_admin'],
  });
  await page.goto(`${ORIGIN}/`);

  await expect(page.locator('[data-view="manager"]')).toHaveCount(1);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(1);
  await expect(page.locator('[data-view="employee"]')).toHaveCount(1);
  await page.locator('[data-view="manager"]').click();
  await expect(page.locator('[data-manager-workspace-root]')).toBeVisible();
  await page.locator('[data-view="tenantAdmin"]').click();
  await expect(page.locator('[data-tenant-admin-shell]')).toBeVisible();

  await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
  const profile = page.getByRole('dialog');
  await expect(profile.getByText('Conference Manager & Tenant-Administration', { exact: true })).toBeVisible();
  await profile.locator('#profileLanguage').selectOption('en');
  await expect(profile).toHaveCount(0);
  await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
  await expect(page.getByRole('dialog')
    .getByText('Conference Manager & tenant administration', { exact: true })).toBeVisible();
});

test('REG-03: dual role restores direct Tenant Admin entry and keeps Manager report and Room-price ownership separate', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager', 'tenant_admin'],
  });
  await page.goto(`${ORIGIN}/#tenant-admin/users`);
  await expect(page.locator('[data-tenant-admin-section-content="users"] h2')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-tenant-admin-section-content="users"] h2')).toBeVisible();
  await expect(page.locator('[data-view="employee"]')).toHaveCount(1);
  await expect(page.locator('[data-view="manager"]')).toHaveCount(1);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(1);

  const managerNavigation = page.locator('[data-view="manager"]');
  await managerNavigation.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#viewTitle')).toBeFocused();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect.poll(() => fixture.reportReads.length).toBe(1);
  await expect(page.locator('[data-report-content]')).toBeVisible();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  await expect(page.locator('#manager-room-price-amount-0')).toBeVisible();

  await page.locator('[data-view="tenantAdmin"]').click();
  await page.locator('[data-tenant-admin-section="locations"]').click();
  await expect(page.locator('[data-tenant-admin-section-content="locations"]')).toBeVisible();
  await expect(page.locator('#manager-room-price-amount-0')).toHaveCount(0);
  await expect(page.locator('[data-report-content]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-tenant-admin-section-content="locations"]')).toBeVisible();
  await expect(page.locator('[data-view="manager"]')).toHaveCount(1);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(1);
});

test('Production session with a partial Manager permission union fails closed', async ({ page }) => {
  const malformed = sessionPayload(['employee', 'conference_manager']);
  malformed.permissions = malformed.permissions.filter((permission) => (
    permission !== 'tenant:catalogue:manage'
  ));
  await installProductionApplicationFixture(page, { session: malformed });
  await page.goto(`${ORIGIN}/`);

  await expect(page.locator('#viewTitle')).toHaveText('Sichere Anmeldung nicht verfügbar');
  await expect(page.locator('[data-view="manager"]')).toHaveCount(0);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(0);
  await expect(page.locator('[data-view="employee"]')).toHaveCount(0);
});

test('production onboarding explains permissions and maps admin, revoked and Graph failures to recovery guidance', async ({ page }, testInfo) => {
  await installProductionApplicationFixture(page, {
    roles: ['employee', 'tenant_admin'],
    microsoft365: {
      connection: {
        status: 'revoked',
        placesPermission: 'missing',
        calendarsPermission: 'missing',
        reason: 'provider_unauthorized',
      },
      connectError: { status: 409, code: 'ONBOARDING_UNAVAILABLE' },
      verifyError: { status: 503, code: 'MICROSOFT365_CONNECTION_UNAVAILABLE' },
    },
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="tenantAdmin"]').click();
  await page.locator('[data-tenant-admin-section="microsoft365"]').click();
  const onboarding = page.locator('[data-tenant-onboarding]');

  await expect(onboarding.getByText(/Place\.Read\.All.*Places-Lesezugriff/)).toBeVisible();
  await expect(onboarding.getByText(/Calendars\.ReadBasic\.All.*Kalender-Basislesezugriff/)).toBeVisible();
  await expect(onboarding.getByText(/Berechtigung wurde widerrufen/)).toBeVisible();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '25', state: 'microsoft-seven-step-revoked-fixture', roles: ['employee', 'tenant_admin'] });

  await onboarding.getByRole('button', { name: 'Erneut verbinden' }).click();
  await expect(onboarding.getByText(/mandantenweite Admin-Zustimmung nicht erteilen/)).toBeVisible();

  await onboarding.getByRole('button', { name: 'Verbindung und Berechtigungen prüfen' }).click();
  await expect(onboarding.getByText(/Microsoft Graph oder die sichere Verbindung ist vorübergehend nicht verfügbar/)).toBeVisible();
  await attachCustomerScreenEvidence(page, testInfo, { screen: '25', state: 'microsoft-fixture-recovery-guidance', roles: ['employee', 'tenant_admin'] });
});

for (const language of ['de', 'en']) {
  test(`CO-305: the seven-day summary excludes later dates without losing Upcoming requests in ${language}`, async ({ page }, testInfo) => {
    await page.clock.setFixedTime(new Date('2028-03-26T00:30:00.000Z'));
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    const source = confirmedV2RequestFixture();
    const periods = [
      ['Later booking', '2028-04-02T07:00:00.000Z', '2028-04-02T08:00:00.000Z'],
      ['Last included day', '2028-03-31T22:30:00.000Z', '2028-03-31T23:30:00.000Z'],
      ['Today booking', '2028-03-26T02:00:00.000Z', '2028-03-26T03:00:00.000Z'],
      ['Exclusive next-week boundary', '2028-04-01T22:00:00.000Z', '2028-04-01T23:00:00.000Z'],
    ];
    periods.forEach(([title, startsAt, endsAt], index) => fixture.requests().push({ ...source,
      id: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      startsAt, endsAt, details: { ...source.details, title },
    }));
    fixture.requests().sort((a, b) => b.startsAt.localeCompare(a.startsAt) || a.id.localeCompare(b.id));
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    const summary = page.locator('.manager-overview-card').filter({ has: page.getByRole('heading', {
      name: language === 'de' ? 'Heute & nächste 7 Tage' : 'Today & next 7 days', exact: true,
    }) });
    await expect(summary.locator('.manager-overview-row strong')).toHaveText(['Today booking', 'Last included day']);
    await expect(page.locator('[data-manager-quick="NEXT_SEVEN"] strong')).toHaveText('2');
    await expect(page.locator('[data-manager-quick="UPCOMING"] strong')).toHaveText('4');
    await summary.getByRole('button', { name: language === 'de' ? 'Öffnen' : 'Open', exact: true }).first().click();
    await expect(page.locator('[data-production-request-id="66666666-6666-4666-8666-000000000002"]')).toBeFocused();
    await page.locator('[data-manager-quick="NEXT_SEVEN"]').click();
    await expect(page.locator('[data-production-request-id]')).toHaveCount(2);
    await expect(page.locator('[data-manager-quick="NEXT_SEVEN"]')).toBeFocused();
    await page.locator('[data-manager-quick="UPCOMING"]').click();
    await expect(page.locator('[data-production-request-id]')).toHaveCount(4);
    await expect(page.getByRole('heading', { name: 'Later booking', exact: true })).toBeVisible();
    for (const request of fixture.requests()) {
      if (['Today booking', 'Last included day'].includes(request.details.title)) request.status = 'Cancelled';
    }
    await page.getByRole('button', { name: language === 'de' ? 'Aktualisieren' : 'Refresh', exact: true }).click();
    await expect(summary.locator('.manager-overview-row')).toHaveCount(0);
    await expect(summary).toContainText(language === 'de'
      ? 'Keine kommenden Termine in den nächsten 7 Tagen.' : 'No upcoming events in the next 7 days.');
    await expect(page.locator('[data-manager-quick="NEXT_SEVEN"] strong')).toHaveText('0');
    await expect(page.locator('[data-manager-quick="UPCOMING"] strong')).toHaveText('2');
    await expect(page.locator('[data-production-request-id]')).toHaveCount(2);
    await page.locator('.manager-overview-columns').scrollIntoViewIfNeeded();
    await attachCustomerScreenEvidence(page, testInfo, { screen: '14', state: 'empty-seven-day-summary-with-later-upcoming',
      roles: ['employee', 'conference_manager'] });
    expect(fixture.writes).toHaveLength(0);
    expect(fixture.workflowWrites).toHaveLength(0);
  });
}

test('MGR-01 MGR-02 MGR-03 MGR-11 MGR-12 MGR-14: restored Manager cockpit keeps filters and keyboard tabs with embedded business administration', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
  fixture.requests().push({ ...confirmedV2RequestFixture(), status: 'Submitted' });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'Jetzt zu bearbeiten' })).toBeVisible();
  await expect(panel.locator('.manager-filter-count')).toContainText('1 von 1');
  await page.getByLabel('Suche').fill('No matching request');
  await page.getByLabel('Suche').press('Enter');
  await expect(panel).toContainText('Keine Anfragen passen zu diesen Filtern.');
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(page.locator('#managerSearch')).toBeFocused();
  await expect(panel.locator('[data-production-request-id]')).toHaveCount(1);
  const bookings = page.locator('[data-manager-tab="BOOKINGS"]');
  await bookings.focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Administration' })).toBeFocused();
  await expect(panel).toHaveAttribute('aria-labelledby', 'managerTab-ADMIN');
  await expect(panel.locator('[data-manager-business-settings-root]')).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveCount(0);
  await expect(panel).not.toContainText('Microsoft 365');
  await page.locator('[data-view="welcome"]').click();
  await page.locator('[data-view="manager"]').click();
  await expect(page.getByRole('tab', { name: 'Administration' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-manager-business-settings-root]')).toBeVisible();
  await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
  await page.getByRole('dialog').locator('#profileLanguage').selectOption('en');
  await expect(page.getByRole('tab', { name: 'Room planning' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Administration' })).toHaveAttribute('aria-selected', 'true');
  for (const viewport of [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      rightEdges: [...document.querySelectorAll('body *')]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 12)
        .map((element) => ({
          tag: element.tagName,
          className: typeof element.className === 'string' ? element.className : '',
          width: Math.ceil(element.getBoundingClientRect().width),
          right: Math.ceil(element.getBoundingClientRect().right),
          ancestors: [...(function* parents() {
            let parent = element.parentElement;
            while (parent && parent !== document.body) {
              yield `${parent.tagName.toLowerCase()}${parent.id ? `#${parent.id}` : ''}${parent.classList.length ? `.${[...parent.classList].join('.')}` : ''}:${Math.ceil(parent.getBoundingClientRect().width)}`;
              parent = parent.parentElement;
            }
          }())].slice(0, 7),
        })),
    }));
    expect(overflow.documentWidth, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewportWidth);
  }
});

test('MGR-04 MGR-08 MGR-09: Manager room plan offers a bounded timeline, retained date and keyboard entry to request history', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
  const request = confirmedV2RequestFixture();
  fixture.requests().push(request);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Raumplanung' }).click();
  await page.locator('#productionRoomPlanDate').fill(request.startsAt.slice(0, 10));
  await page.locator('#productionRoomPlanDate').dispatchEvent('change');
  await expect(page.getByRole('table')).toContainText('Updated conference');
  await page.getByRole('radio', { name: 'Zeitplan' }).check();
  const timeline = page.getByRole('region', { name: 'Raumbelegung' });
  await expect(timeline).toBeVisible();
  const entry = timeline.getByRole('button', { name: /Updated conference/ });
  await expect(entry).toBeVisible();
  await entry.focus();
  await page.keyboard.press('Enter');
  const preview = page.locator('#managerRoomPlanPreview');
  await expect(preview.getByRole('heading')).toBeFocused();
  await preview.getByRole('button', { name: 'Anfrage öffnen' }).click();
  const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
  await expect(card).toBeFocused();
  await expect(card).toContainText('Angefragt von: Nicht dokumentiert');
  await card.getByRole('button', { name: 'Verlauf' }).click();
  const history = page.getByRole('dialog', { name: 'Verlauf' });
  await expect(history.getByRole('list')).toBeVisible();
  await expect(history).toContainText('Rolle bei der Aktion: Nicht dokumentiert');
  await page.keyboard.press('Escape');
  await expect(card.getByRole('button', { name: 'Verlauf' })).toBeFocused();
  await page.getByRole('tab', { name: 'Raumplanung' }).click();
  await expect(page.locator('#productionRoomPlanDate')).toHaveValue(request.startsAt.slice(0, 10));
  await expect(page.getByRole('radio', { name: 'Zeitplan' })).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('EMP-13 MGR-04 MGR-06 MGR-08: API-03 attribution stays historical and a latest terminal change permits a new proposal', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
  const requesterAttribution = { displayName: 'Historical Requester' };
  const current = { ...confirmedV2RequestFixture(), requesterAttribution };
  fixture.requests().push(current);
  const changeBase = {
    id: '33333333-3333-4333-8333-333333333333',
    status: 'rejected',
    roomId: current.roomId,
    startsAt: current.startsAt,
    endsAt: current.endsAt,
    internalParticipants: 3,
    externalParticipants: 0,
    rejectionReason: 'The requested change was declined.',
    createdAt: '2026-08-26T10:00:00.000Z',
    updatedAt: '2026-08-26T11:00:00.000Z',
    baseRequestVersion: current.version,
  };
  const projection = appliedRequest(current, changeBase);
  const terminalChange = {
    ...changeBase,
    requestSchemaVersion: 2,
    request: projection.request,
    proposedRequest: { ...projection.proposedRequest, requesterAttribution },
    initiatorAttribution: {
      displayName: 'Historical Proposal Author', roleAtAction: 'employee',
    },
    deciderAttribution: {
      displayName: 'Historical Decision Owner', roleAtAction: 'conference_manager',
    },
  };
  await page.route(/\/api\/v1\/application\/requests(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({
      schemaVersion: 3,
      asOf: '2026-09-24T12:00:00.000Z',
      requests: [current],
      page: { limit: 10, complete: true, nextCursor: null },
    }) });
  });
  await page.route(`${ORIGIN}/api/v1/requests/${REQUEST_ID}/history?**`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({
      schemaVersion: 3,
      requestId: API_REQUEST_ID,
      asOfVersion: current.version,
      history: [{
        version: current.version,
        schemaVersion: current.schemaVersion,
        operation: 'transitioned',
        capturedAt: '2026-08-26T11:00:00.000Z',
        request: current,
        actorAttribution: {
          displayName: 'Historical Audit Actor', roleAtAction: 'conference_manager',
        },
      }],
      page: { limit: 10, complete: true, nextCursor: null },
    }) });
  });
  await page.route(`${ORIGIN}/api/v1/requests/${REQUEST_ID}/booking-change`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({
      schemaVersion: 3,
      result: { change: terminalChange, requestRef: requestRef(current) },
    }) });
  });

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
  await expect(card).toContainText('Angefragt von: Historical Requester');
  await expect(card).not.toContainText('Angefragt von: Conference Manager');
  await expect(card).toContainText('Änderung vorgeschlagen von: Historical Proposal Author');
  await expect(card).toContainText('Entschieden von: Historical Decision Owner');
  await expect(card.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
  await card.getByRole('button', { name: 'Verlauf' }).click();
  const history = page.getByRole('dialog', { name: 'Verlauf' });
  await expect(history).toContainText('Historical Audit Actor');
  await expect(history).not.toContainText('Conference Manager · Rolle bei der Aktion');
  await page.keyboard.press('Escape');
  await card.getByRole('button', { name: 'Bestätigte Buchung ändern' }).click();
  await expect(page.getByRole('dialog', { name: 'Bestätigte Buchung ändern' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('[data-view="requests"]').click();
  const employeeCard = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
  await expect(employeeCard).toContainText('Abgelehnt');
  await expect(employeeCard.getByRole('button', { name: 'Bestätigte Buchung ändern' })).toBeEnabled();
});

test('MGR-05 MGR-07 MGR-13: Manager confirmation requires review and cancellation retains the request', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
  fixture.requests().push({ ...confirmedV2RequestFixture(), status: 'In Review' });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
  await card.getByRole('button', { name: 'Bestätigen', exact: true }).click();
  expect(fixture.writes).toHaveLength(0);
  const review = page.getByRole('dialog', { name: 'Anfrage verbindlich bestätigen?' });
  await expect(review).toContainText('Updated conference');
  await review.getByRole('button', { name: 'Bestätigen', exact: true }).click();
  await expect(card).toContainText('Bestätigt');
  expect(fixture.writes[0].body).toEqual({ transition: 'confirm' });
  await card.getByRole('button', { name: 'Anfrage stornieren' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Anfrage stornieren' }).click();
  await expect(card).toContainText('Storniert');
  expect(fixture.requests()).toHaveLength(1);
  await expect(page.getByRole('button', { name: /löschen|delete/i })).toHaveCount(0);
});

// Jan 1 in Berlin while the UTC year is still 2026. Node fixtures and browser
// time must share a reporting year even when the real clock crosses December.
const reportAsOf = '2026-12-31T23:30:00.000Z';
const reportBookingDate = '2027-01-15';

test('MGR-10: reports render server results and date periods with localized hours, empty recovery and reflow', async ({ page }) => {
  await page.clock.setFixedTime(new Date(reportAsOf));
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
  const request = confirmedV2RequestFixture(reportBookingDate);
  const ranges = [];
  await page.route(`${ORIGIN}/api/v1/application/reports/requests?**`, async (route) => {
    const url = new URL(route.request().url());
    const fromInclusive = url.searchParams.get('from');
    const toExclusive = url.searchParams.get('to');
    ranges.push({ fromInclusive, toExclusive });
    const included = request.startsAt >= fromInclusive && request.startsAt < toExclusive;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      schemaVersion: 2, asOf: reportAsOf,
      range: { field: 'startsAt', fromInclusive, toExclusive, timeZone: 'UTC' },
      requests: included ? [request] : [], page: { limit: 10, complete: true, nextCursor: null },
    }) });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Reports' }).click();
  const results = page.locator('[data-report-content]');
  await expect(results.getByRole('table', { name: 'Raumauslastung' })).toContainText('Room A');
  await expect(results).toContainText('Operative Hinweise');
  expect(ranges.at(-1)).toEqual({ fromInclusive: '2026-12-31T23:00:00.000Z', toExclusive: '2027-12-31T23:00:00.000Z' });
  await page.locator('#managerReportDate').fill('2026-12-31');
  await page.locator('#managerReportDate').dispatchEvent('change');
  await expect(results).toContainText('Keine bestätigten Raumbuchungen im Zeitraum.');
  expect(ranges.at(-1)).toEqual({ fromInclusive: '2025-12-31T23:00:00.000Z', toExclusive: '2026-12-31T23:00:00.000Z' });
  await page.locator('#managerReportPeriod').selectOption('DAY');
  await page.locator('#managerReportDate').fill('2026-03-29');
  await page.locator('#managerReportDate').dispatchEvent('change');
  await expect.poll(() => ranges.at(-1)).toEqual({ fromInclusive: '2026-03-28T23:00:00.000Z', toExclusive: '2026-03-29T22:00:00.000Z' });
  await expect(results).toContainText('Keine bestätigten Raumbuchungen im Zeitraum.');
  await page.locator('#managerReportDate').fill(request.startsAt.slice(0, 10));
  await page.locator('#managerReportDate').dispatchEvent('change');
  await expect(results.getByRole('table', { name: 'Raumauslastung' })).toContainText('Room A');
  for (const period of ['MONTH', 'QUARTER', 'YEAR']) {
    await page.locator('#managerReportPeriod').selectOption(period);
    await expect(results.getByRole('table', { name: 'Raumauslastung' })).toContainText('Room A');
  }
  await page.locator('#managerReportDate').fill('');
  await page.locator('#managerReportDate').dispatchEvent('change');
  await expect(page.locator('#managerReportDate')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#managerReportDate')).toBeFocused();
  await expect(results).toBeEmpty();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(fixture.writes).toHaveLength(0);
});

test('MGR-10: reports retain a historical Site after its last Room moves elsewhere', async ({ page }) => {
  const catalog = catalogPayload();
  catalog.catalog.sites.push({
    id: 'new-york', name: 'New York', active: true, timeZone: 'America/New_York',
  });
  catalog.catalog.rooms[0] = {
    ...catalog.catalog.rooms[0], siteId: 'new-york', name: 'Room A now in New York',
  };
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'], catalog,
  });
  const request = confirmedV2RequestFixture();
  await page.route(`${ORIGIN}/api/v1/application/reports/requests?**`, async (route) => {
    const url = new URL(route.request().url());
    const fromInclusive = url.searchParams.get('from');
    const toExclusive = url.searchParams.get('to');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      schemaVersion: 2,
      asOf: '2026-09-01T12:00:00.000Z',
      range: { field: 'startsAt', fromInclusive, toExclusive, timeZone: 'UTC' },
      requests: [request],
      page: { limit: 10, complete: true, nextCursor: null },
    }) });
  });

  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Reports' }).click();
  await expect(page.locator('#managerReportSite')).toHaveValue('berlin');
  await expect(page.locator('#managerReportSite option')).toHaveText(['Berlin', 'New York']);
  await page.locator('#managerReportDate').fill(request.startsAt.slice(0, 10));
  await page.locator('#managerReportDate').dispatchEvent('change');
  await expect(page.locator('[data-report-content]')
    .getByRole('table', { name: 'Raumauslastung' })).toContainText('Room A');
  await expect(page.locator('[data-report-content]')).not.toContainText('Room A now in New York');
  expect(fixture.writes).toHaveLength(0);
});

test('Production onboarding opens Tenant Admin without loading unavailable business projections', async ({ page }) => {
  const roles = ['employee', 'tenant_admin'];
  const session = sessionPayload(roles);
  session.tenant.status = 'onboarding';
  const fixture = await installProductionApplicationFixture(page, { session, roles });
  const businessReads = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/application/requests')) businessReads.push(request.url());
  });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('[data-view="tenantAdmin"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-tenant-admin-shell]')).toBeVisible();
  expect(fixture.catalogReads).toEqual([]);
  expect(businessReads).toEqual([]);
});


for (const language of ['de', 'en']) {
  test(`CO-306: search preserves full catalogue snapshots and reveals invalid hidden editors in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalogueSettings = structuredClone(catalogueSettingsPayload().catalogue);
    catalogueSettings.equipment = Array.from({ length: 18 }, (_, index) => ({
      id: `equipment-${index}`, name: `Equipment ${index}`, description: null,
      price: { amountMinor: index * 100, currency: 'EUR' }, active: true,
      order: index, siteIds: [], roomIds: index === 7 ? ['retired-room'] : [],
    }));
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalogueSettings });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    await page.getByRole('button', { name: language === 'de' ? 'Services & Ausstattung' : 'Services & equipment', exact: true }).click();
    const search = page.locator('#manager-equipment-search');
    await search.fill('Equipment 7');
    const entry = page.locator('[data-catalogue-entry-id="equipment-7"]');
    const disclosure = entry.locator('..');
    await disclosure.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    const name = page.locator('#manager-catalogue-equipment-equipment-7-name');
    await name.fill('Updated equipment');
    await expect(page.locator('#manager-catalogue-equipment-equipment-7-rooms')).toHaveValues(['retired-room']);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '18', state: 'filtered-equipment-and-retained-reference',
      roles: ['employee', 'conference_manager'] });
    await search.fill('No match');
    await page.getByRole('button', { name: language === 'de' ? 'Speichern' : 'Save', exact: true }).click();
    await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
    const saved = fixture.catalogueWrites[0].body.catalogue;
    expect(saved.equipment).toHaveLength(18);
    expect(saved.equipment[7]).toEqual({ ...catalogueSettings.equipment[7], name: 'Updated equipment' });
    expect(saved.equipment.filter((_, index) => index !== 7)).toEqual(catalogueSettings.equipment.filter((_, index) => index !== 7));
    expect(saved.services).toEqual(catalogueSettings.services);
    expect(saved.roomPrices).toEqual(catalogueSettings.roomPrices);
    expect(fixture.catalogueWrites[0].csrf).toBe(CSRF_TOKEN);
    await search.fill('Updated equipment');
    await disclosure.locator(':scope > summary').click();
    await name.fill('   ');
    await search.fill('Equipment 0');
    await page.getByRole('button', { name: language === 'de' ? 'Speichern' : 'Save', exact: true }).click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(search).toHaveValue('');
    expect(fixture.catalogueWrites).toHaveLength(1);
  });
}

function catalogueStatusSettings() {
  const catalogueSettings = structuredClone(catalogueSettingsPayload().catalogue);
  catalogueSettings.services = [{ id: 'service-support', name: 'Video support', description: null,
    price: { amountMinor: 1250, currency: 'EUR' }, active: false, order: 1, siteIds: ['berlin'], roomIds: ['room-a'] }];
  catalogueSettings.equipment = [
    { id: 'equipment-a', name: 'Projector', description: null, price: { amountMinor: 500, currency: 'EUR' },
      active: false, order: 1, siteIds: ['retired-site'], roomIds: ['retired-room'] },
    { id: 'equipment-b', name: 'Whiteboard', description: null, price: { amountMinor: 0, currency: 'EUR' },
      active: true, order: 2, siteIds: [], roomIds: [] },
  ];
  catalogueSettings.cateringItems[0].active = false;
  // The authoritative contract rejects active packages containing inactive items.
  catalogueSettings.cateringPackages[0].active = false;
  catalogueSettings.cateringItems[0].siteIds = ['berlin'];
  catalogueSettings.cateringItems[0].roomIds = ['room-a'];
  return catalogueSettings;
}

async function managerCatalogueActionLayout(page) {
  return page.evaluate(() => {
    const actions = (selector) => [...document.querySelectorAll(selector)].map((element) => {
      const words = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        for (const match of text.textContent.matchAll(/[\p{L}\p{M}]+/gu)) {
          const range = document.createRange();
          range.setStart(text, match.index); range.setEnd(text, match.index + match[0].length);
          words.push({ text: match[0], fragments: [...range.getClientRects()].map((rect) => rect.toJSON()) });
        }
      }
      return { text: element.textContent, tag: element.tagName, bounds: element.getBoundingClientRect().toJSON(), words };
    });
    return { viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth,
      tabs: actions('.manager-surface .manager-tabs [role="tab"]'),
      bulkActions: actions('[data-manager-business-settings-root] [data-tenant-bulk-transfer] > .button-row > button'),
    };
  });
}

function expectManagerCatalogueActionReflow(layout) {
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.tabs).toHaveLength(4);
  expect(layout.bulkActions).toHaveLength(4);
  for (const control of [...layout.tabs, ...layout.bulkActions]) {
    expect(control.tag).toBe('BUTTON');
    expect(control.bounds.width).toBeGreaterThanOrEqual(44);
    expect(control.bounds.height).toBeGreaterThanOrEqual(44);
    expect(control.bounds.left).toBeGreaterThanOrEqual(0);
    expect(control.bounds.right).toBeLessThanOrEqual(layout.viewportWidth);
    expect(control.words.length).toBeGreaterThan(0);
    for (const word of control.words) {
      const label = `${layout.viewportWidth}px: ${control.text}: ${word.text}`;
      expect(word.fragments.length, label).toBeGreaterThan(0);
      const tops = word.fragments.map((fragment) => fragment.top);
      // A translated label may wrap between words; a word must stay on one line.
      expect(Math.max(...tops) - Math.min(...tops), label).toBeLessThanOrEqual(1);
      for (const fragment of word.fragments) {
        expect(fragment.left, label).toBeGreaterThanOrEqual(control.bounds.left - 1);
        expect(fragment.right, label).toBeLessThanOrEqual(control.bounds.right + 1);
        expect(fragment.top, label).toBeGreaterThanOrEqual(control.bounds.top - 1);
        expect(fragment.bottom, label).toBeLessThanOrEqual(control.bounds.bottom + 1);
      }
    }
  }
  const columns = layout.viewportWidth <= 380 ? 1 : (layout.viewportWidth <= 980 ? 2 : 4);
  layout.tabs.forEach((tab, index) => {
    expect(Math.abs(tab.bounds.width - layout.tabs[0].bounds.width)).toBeLessThanOrEqual(1);
    const rowStart = layout.tabs[Math.floor(index / columns) * columns].bounds;
    expect(Math.abs(tab.bounds.top - rowStart.top)).toBeLessThanOrEqual(1);
    if (index >= columns) expect(tab.bounds.top).toBeGreaterThanOrEqual(layout.tabs[index - columns].bounds.bottom);
  });
  if (layout.viewportWidth <= 520) {
    layout.bulkActions.forEach((action, index) => {
      expect(Math.abs(action.bounds.left - layout.bulkActions[0].bounds.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(action.bounds.width - layout.bulkActions[0].bounds.width)).toBeLessThanOrEqual(1);
      if (index) expect(action.bounds.top).toBeGreaterThanOrEqual(layout.bulkActions[index - 1].bounds.bottom);
    });
  }
}

for (const language of ['de', 'en']) {
  test(`CO-306 catalogue status filters are neutral and summaries follow complete saved snapshots (${language})`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalogueSettings = catalogueStatusSettings();
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalogueSettings });
    const activeLabel = language === 'de' ? 'Aktiv' : 'Active';
    const inactiveLabel = language === 'de' ? 'Inaktiv' : 'Inactive';
    const sitesLabel = language === 'de' ? 'Standorte: Berlin' : 'Sites: Berlin';
    const roomsLabel = language === 'de' ? 'Räume: Room A' : 'Rooms: Room A';
    const priceLabel = (amount, currency) => `${language === 'de' ? 'Preis' : 'Price'}: ${
      new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency }).format(amount)}`;
    const summaryFor = (id) => page.locator(`[data-catalogue-entry-id="${id}"]`)
      .locator('..').locator(':scope > summary .catalogue-editor-summary > span');
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    await page.locator('#manager-rooms-status').selectOption('inactive');
    const services = page.getByRole('button', { name: language === 'de' ? 'Services & Ausstattung' : 'Services & equipment', exact: true });
    await services.click();
    await expect(page.locator('dialog')).toHaveCount(0);
    await expect(summaryFor('service-support')).toHaveText([inactiveLabel, priceLabel(12.5, 'EUR'), sitesLabel, roomsLabel]);
    await page.locator('#manager-services-status').selectOption('active');
    await expect(page.locator('#manager-catalogue-services-service-support-name')).toBeHidden();
    await expect(page.locator('#manager-catalogue-services-service-support-name')).toHaveValue('Video support');
    await page.locator('#manager-equipment-status').selectOption('active');
    await page.locator('#manager-equipment-search').fill('Whiteboard');
    await expect(summaryFor('equipment-b')).toHaveText([
      activeLabel, priceLabel(0, 'EUR'),
      language === 'de' ? 'Keine Standort-Einschränkung' : 'No site restriction',
      language === 'de' ? 'Keine Raum-Einschränkung' : 'No room restriction',
    ]);
    await page.getByRole('button', { name: 'Catering', exact: true }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
    await expect(summaryFor('item-coffee')).toHaveText([inactiveLabel, priceLabel(2.5, 'EUR'), sitesLabel, roomsLabel]);
    await expect(summaryFor('package-coffee')).toHaveText([
      inactiveLabel, priceLabel(5, 'EUR'),
      language === 'de' ? 'Keine Standort-Einschränkung' : 'No site restriction',
      language === 'de' ? 'Keine Raum-Einschränkung' : 'No room restriction',
    ]);
    await page.locator('#manager-cateringItems-status').selectOption('active');
    await page.locator('#manager-packages-status').selectOption('inactive');
    await expect(page.locator('[data-catalogue-entry-id]')).toHaveCount(2);
    expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await services.click();
    await expect(page.locator('dialog')).toHaveCount(0);
    const prefix = '#manager-catalogue-equipment-equipment-a';
    await page.locator(`${prefix}-name`).fill('Updated projector');
    await page.locator(`${prefix}-amount`).fill('15.25');
    await page.locator(`${prefix}-currency`).selectOption('CHF');
    await page.locator(`${prefix}-sites`).selectOption(['berlin', 'retired-site']);
    await page.locator(`${prefix}-active`).check();
    const unavailable = language === 'de' ? 'Nicht mehr verfügbare Auswahl 1' : 'Unavailable selection 1';
    await expect(summaryFor('equipment-a')).toHaveText([
      activeLabel, priceLabel(15.25, 'CHF'),
      `${sitesLabel} ${language === 'de' ? 'und 1 weiterer' : 'and 1 more'}`,
      `${language === 'de' ? 'Räume' : 'Rooms'}: ${unavailable}`,
    ]);
    await expect(page.locator(`${prefix}-rooms`)).toHaveValues(['retired-room']);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '18', state: 'draft-summary-and-retained-unknown-scope',
      roles: ['employee', 'conference_manager'] });
    await page.locator('#manager-equipment-status').selectOption('inactive');
    await page.locator('#manager-equipment-search').fill('Updated projector');
    await expect(page.locator(`${prefix}-name`)).toBeHidden();
    expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    const save = page.getByRole('button', { name: language === 'de' ? 'Speichern' : 'Save', exact: true });
    await save.click();
    await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
    await expect(page.locator(`${prefix}-name`)).toBeVisible();
    await expect(save).toBeEnabled();
    const written = fixture.catalogueWrites[0];
    expect(written.body.expectedRevision).toBe(1);
    expect(written.csrf).toBe(CSRF_TOKEN);
    expect(written.body.catalogue).toEqual({ ...catalogueSettings,
      equipment: [{ ...catalogueSettings.equipment[0], name: 'Updated projector', active: true,
        price: { amountMinor: 1525, currency: 'CHF' }, siteIds: ['berlin', 'retired-site'] }, catalogueSettings.equipment[1]],
    });
    await expect(summaryFor('equipment-a').nth(1)).toHaveText(priceLabel(15.25, 'CHF'));
    await page.locator('#manager-equipment-status').selectOption('inactive');
    await page.locator('#manager-services-search').fill('No match');
    expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await page.locator('[data-view="welcome"]').click();
    await expect(page.locator('#welcomeHeading')).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
    expect(fixture.locationWrites).toHaveLength(0);
  });

  // Capture each responsive state independently of the write/navigation journey.
  for (const width of [390, 768, 1366]) {
    test(`CO-306 Catering controls and summaries reflow in ${language} at ${width}px`, async ({ page }, testInfo) => {
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const catalogueSettings = catalogueStatusSettings();
      const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalogueSettings });
      const inactiveLabel = language === 'de' ? 'Inaktiv' : 'Inactive';
      const sitesLabel = language === 'de' ? 'Standorte: Berlin' : 'Sites: Berlin';
      const roomsLabel = language === 'de' ? 'Räume: Room A' : 'Rooms: Room A';
      const priceLabel = (amount, currency) => `${language === 'de' ? 'Preis' : 'Price'}: ${
        new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency }).format(amount)}`;
      const summaryFor = (id) => page.locator(`[data-catalogue-entry-id="${id}"]`)
        .locator('..').locator(':scope > summary .catalogue-editor-summary > span');
      await page.goto(`${ORIGIN}/`);
      await page.locator('[data-view="manager"]').click();
      await page.getByRole('tab', { name: 'Administration', exact: true }).click();
      await page.getByRole('button', { name: 'Catering', exact: true }).click();
      await expect(page.locator('dialog')).toHaveCount(0);
      await expect(summaryFor('item-coffee')).toHaveText([inactiveLabel, priceLabel(2.5, 'EUR'), sitesLabel, roomsLabel]);
      await expect(summaryFor('package-coffee')).toHaveText([
        inactiveLabel, priceLabel(5, 'EUR'),
        language === 'de' ? 'Keine Standort-Einschränkung' : 'No site restriction',
        language === 'de' ? 'Keine Raum-Einschränkung' : 'No room restriction',
      ]);
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      const root = page.locator('[data-manager-business-settings-root]');
      const actions = root.getByRole('button', { name: new RegExp(language === 'de' ? '^(Speichern|Alle Filter zurücksetzen)$' : '^(Save|Reset all filters)$') });
      await expect(actions).toHaveCount(3);
      for (const action of await actions.all()) {
        await action.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
        await expect(action).toBeInViewport({ ratio: 1 });
        await expect(action).toBeEnabled();
      }
      await page.evaluate(() => scrollTo({ top: 0, left: 0, behavior: 'instant' }));
      const geometry = await root.evaluate((node) => {
        const visible = (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible';
        const bounds = (element) => element.getBoundingClientRect().toJSON();
        return { viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth, scrollX,
          fields: [...node.querySelectorAll('.field-label, .catalogue-editor-name, .catalogue-editor-summary > span, button')]
            .filter(visible).map((element) => {
              const text = document.createRange(); text.selectNodeContents(element);
              return { text: element.textContent, bounds: bounds(element), textBounds: text.getBoundingClientRect().toJSON() };
            }),
          controls: [...node.querySelectorAll('.field input, .field select, .field textarea')].filter(visible)
            .map((element) => ({ id: element.id, bounds: bounds(element), labelled: [...element.labels].some((label) => label.htmlFor === element.id) })),
          // Two-dimensional data may scroll inside this bounded region, never the document.
          scrollRegions: [...node.querySelectorAll('.manager-data-scroll')].filter(visible)
            .map((element) => ({ bounds: bounds(element), clientWidth: element.clientWidth,
              scrollWidth: element.scrollWidth, overflowX: getComputedStyle(element).overflowX })),
        };
      });
      await testInfo.attach(`catalogue-${language}-${width}-geometry`, {
        contentType: 'application/json', body: Buffer.from(JSON.stringify(geometry, null, 2)),
      });
      await attachCustomerScreenEvidence(page, testInfo, { screen: '19', state: 'catalogue-status-and-authoritative-summary',
        roles: ['employee', 'conference_manager'] });
      const actionLayout = await managerCatalogueActionLayout(page);
      await testInfo.attach(`catalogue-${language}-${width}-action-reflow`, {
        contentType: 'application/json', body: Buffer.from(JSON.stringify(actionLayout, null, 2)),
      });
      expectManagerCatalogueActionReflow(actionLayout);
      if (width === 768) {
        // Keep readable labels on both sides of the existing sidebar breakpoint.
        for (const boundaryWidth of [760, 761]) {
          await page.setViewportSize({ width: boundaryWidth, height: 900 });
          const boundaryLayout = await managerCatalogueActionLayout(page);
          await testInfo.attach(`catalogue-${language}-${boundaryWidth}-action-reflow`, {
            contentType: 'application/json', body: Buffer.from(JSON.stringify(boundaryLayout, null, 2)),
          });
          expectManagerCatalogueActionReflow(boundaryLayout);
        }
        await page.setViewportSize({ width, height: 900 });
      }
      const bulkActions = root.locator('[data-tenant-bulk-transfer] > .button-row > button');
      await bulkActions.first().focus();
      await expect(bulkActions.first()).toBeFocused();
      for (const index of [1, 2]) {
        await page.keyboard.press('Tab');
        await expect(bulkActions.nth(index)).toBeFocused();
      }
      await expect(bulkActions.last()).toBeDisabled();
      expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport.width);
      expect(geometry.scrollX).toBe(0);
      expect(geometry.fields.length).toBeGreaterThan(20);
      expect(geometry.controls.length).toBeGreaterThan(10);
      for (const { bounds, textBounds } of geometry.fields) {
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(geometry.viewport.width);
        expect(textBounds.left).toBeGreaterThanOrEqual(bounds.left - 1);
        expect(textBounds.right).toBeLessThanOrEqual(bounds.right + 1);
        expect(textBounds.top).toBeGreaterThanOrEqual(bounds.top - 1);
        expect(textBounds.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
      }
      for (const control of geometry.controls) {
        expect(control.labelled).toBe(true);
        expect(control.bounds.left).toBeGreaterThanOrEqual(0);
        expect(control.bounds.right).toBeLessThanOrEqual(geometry.viewport.width);
      }
      for (const region of geometry.scrollRegions) {
        expect(region.bounds.left).toBeGreaterThanOrEqual(0);
        expect(region.bounds.right).toBeLessThanOrEqual(geometry.viewport.width);
        expect(region.overflowX).toBe('auto');
      }
      expect(fixture.catalogueWrites).toHaveLength(0);
      expect(fixture.locationWrites).toHaveLength(0);
      expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    });
  }

  test(`CO-306 room summaries distinguish absent prices and retain independent filtered drafts (${language})`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalogueSettings = structuredClone(catalogueSettingsPayload().catalogue);
    catalogueSettings.roomPrices = [];
    const locations = structuredClone(locationSettingsPayload().locations);
    locations.configuration.rooms.push({ ...structuredClone(locations.configuration.rooms[0]),
      id: 'room-b', name: 'Room B', active: false });
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalogueSettings, locations });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    const status = page.locator('#manager-rooms-status');
    const name = page.locator('#manager-room-name-0');
    const price = page.locator('#manager-room-price-amount-0');
    const room = page.locator('[data-manager-room-id="room-a"]');
    const summary = room.locator('..').locator(':scope > summary');
    const technical = room.locator(':scope > details').first();
    const internalSite = technical.getByText(language === 'de' ? 'Interne Standort-ID: berlin' : 'Internal site ID: berlin', { exact: true });
    await expect(room.locator(':scope > dl dt')).toHaveText([language === 'de' ? 'Standort' : 'Site']);
    await expect(room.locator(':scope > dl dd')).toHaveText(['Berlin']);
    await expect(room.locator(':scope > p.field-hint')).toHaveText(language === 'de'
      ? 'Technisch verwaltet; Änderungen erfolgen durch den Tenant Admin.'
      : 'Technically managed; changes are made by the Tenant Admin.');
    await expect(internalSite).toBeHidden();
    await expect(room.getByText('berlin', { exact: true })).toHaveCount(0);
    await technical.locator(':scope > summary').click();
    await expect(internalSite).toBeVisible();
    await technical.locator(':scope > summary').click();
    const missingPrice = language === 'de' ? 'Preis nicht verfügbar' : 'Price unavailable';
    await expect(summary.locator('.catalogue-editor-summary > span')).toHaveText([
      language === 'de' ? 'Aktiv' : 'Active', missingPrice, language === 'de' ? 'Standorte: Berlin' : 'Sites: Berlin',
    ]);
    await status.selectOption('inactive');
    await expect(name).toBeHidden();
    await expect(page.locator('[data-manager-room-id]')).toHaveCount(2);
    expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await status.selectOption('active');
    const draftName = `Room ${'A'.repeat(135)}`;
    await name.fill(draftName);
    await price.fill('0');
    await page.locator('#manager-room-price-currency-0').selectOption('GBP');
    await page.locator('#manager-room-active-0').uncheck();
    // A live field edit updates the summary without hiding the current editor.
    await expect(name).toBeVisible();
    await expect(summary.locator('.catalogue-editor-name')).toHaveText(draftName);
    const zeroPrice = new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-GB',
      { style: 'currency', currency: 'GBP' }).format(0);
    await expect(summary.locator('.catalogue-editor-summary > span').nth(0)).toHaveText(language === 'de' ? 'Inaktiv' : 'Inactive');
    await expect(summary.locator('.catalogue-editor-summary > span').nth(1))
      .toHaveText(`${language === 'de' ? 'Preis' : 'Price'}: ${zeroPrice}`);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
    const savePrice = page.getByRole('button', { name: language === 'de' ? 'Raumpreis speichern' : 'Save room price', exact: true }).first();
    await savePrice.click();
    await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
    await expect(savePrice).toBeEnabled();
    expect(fixture.catalogueWrites[0].body.catalogue).toEqual({ ...catalogueSettings,
      roomPrices: [{ roomId: 'room-a', price: { amountMinor: 0, currency: 'GBP' } }],
    });
    await expect(name).toHaveValue(draftName);
    expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '17', state: 'explicit-zero-price-with-independent-room-draft',
      roles: ['employee', 'conference_manager'] });
    // Reapplying the status filter hides the draft, but Save still submits every room.
    await status.selectOption('all');
    await status.selectOption('active');
    await expect(name).toBeHidden();
    const save = page.getByRole('button', { name: language === 'de' ? 'Speichern' : 'Save', exact: true });
    await save.click();
    await expect.poll(() => fixture.locationWrites.length).toBe(1);
    await expect(name).toBeVisible();
    await expect(save).toBeEnabled();
    expect(fixture.locationWrites[0].body.expectedRevision).toBe(1);
    expect(fixture.locationWrites[0].body.configuration).toEqual({ ...locations.configuration,
      rooms: [{ ...locations.configuration.rooms[0], name: draftName, active: false }, locations.configuration.rooms[1]],
    });
    await expect(summary.locator('.catalogue-editor-summary > span').nth(1))
      .toHaveText(`${language === 'de' ? 'Preis' : 'Price'}: ${zeroPrice}`);
    await price.fill('');
    await expect(summary.locator('.catalogue-editor-summary > span').nth(1)).toHaveText(missingPrice);
    await savePrice.click();
    await expect.poll(() => fixture.catalogueWrites.length).toBe(2);
    await expect(savePrice).toBeEnabled();
    expect(fixture.catalogueWrites[1].body.expectedRevision).toBe(2);
    expect(fixture.catalogueWrites[1].body.catalogue).toEqual(catalogueSettings);
    await status.selectOption('active');
    await page.locator('[data-view="welcome"]').click();
    await expect(page.locator('#welcomeHeading')).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
  });
}

test('Manager business references use named selections and keyboard-accessible DE/EN help', async ({ page }) => {
  const catalogueSettings = structuredClone(catalogueSettingsPayload().catalogue);
  catalogueSettings.services = [{ id: 'service-support', name: 'Video support', description: null,
    price: { amountMinor: 1250, currency: 'EUR' }, active: true, order: 1, siteIds: [], roomIds: [] }];
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalogueSettings });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business-Einstellungen', exact: true }).getByRole('button', { name: 'Räume', exact: true }).click();
  const services = page.locator('#manager-room-services-0');
  await expect(services).toHaveAttribute('multiple', 'multiple');
  await expect(services.locator('option')).toHaveText(['Video support']);
  await services.selectOption('service-support');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.locationWrites.length).toBe(1);
  expect(fixture.locationWrites[0].body.configuration.rooms[0].serviceIds).toEqual(['service-support']);
  await page.getByRole('button', { name: 'Services & Ausstattung', exact: true }).click();
  const sites = page.locator('#manager-catalogue-services-service-support-sites');
  await expect(sites.locator('option')).toHaveText(['Berlin']);
  await sites.selectOption('berlin');
  await page.locator('#manager-catalogue-services-service-support-rooms').selectOption('room-a');
  // Native summary has disclosure semantics, not an invented ARIA role.
  const summary = page.locator('.manager-field-help summary').first();
  await summary.focus(); await expect(summary).toBeFocused(); await page.keyboard.press('Enter');
  await expect(summary.locator('..')).toHaveAttribute('open', '');
  await expect(page.locator('#manager-catalogue-services-service-support-amount-help-description')).toBeVisible();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
  expect(fixture.catalogueWrites[0].body.catalogue.services[0]).toMatchObject({ siteIds: ['berlin'], roomIds: ['room-a'] });
  await expect(page.locator('#manager-catalogue-services-service-support-sites')).toHaveValues(['berlin']);
  const bounds = await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
  expect(bounds.content).toBeLessThanOrEqual(bounds.width + 1);
  await page.evaluate(() => localStorage.setItem('conference_language_v1', 'en'));
  await page.reload();
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Business settings', exact: true }).getByRole('button', { name: 'Rooms', exact: true }).click();
  await page.getByRole('button', { name: 'Services & equipment', exact: true }).click();
  const englishSummary = page.locator('.manager-field-help summary').first();
  await expect(englishSummary).toHaveText('ⓘ More information');
  await englishSummary.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('#manager-catalogue-services-service-support-amount-help-description')).toContainText('12.50 EUR');
});

test('EMP-03: room cards and review resolve catalogue equipment references without displaying internal UUIDs',async({ page })=>{
  const catalog=catalogPayload(),id='ba000000-0000-4000-8000-000000000001',unknown='ba000000-0000-4000-8000-000000000002';
  catalog.catalog.rooms[0].equipment=[id,'Whiteboard',unknown];
  catalog.catalog.equipment=[{ id,name: 'Display 86 Zoll',description: null,active: true,order: 1,
    price: { amountMinor: 0,currency: 'EUR' },siteIds: ['berlin'],roomIds: ['room-a'] }];
  const fixture=await installProductionApplicationFixture(page,{ catalog });
  await page.goto(`${ORIGIN}/`);await page.locator('[data-view="employee"]').click();await openEmployeeRoomStep(page);
  const card=page.locator('[data-room-id="room-a"]');
  await expect(card).toContainText('Ausstattung: Display 86 Zoll, Whiteboard, Ausstattung nicht verfügbar');
  await expect(card).not.toContainText(id);await expect(card).not.toContainText(unknown);
  await page.getByRole('radio',{ name: /Room A/ }).check();
  await page.getByRole('button',{ name: 'Raumverfügbarkeit prüfen' }).click();await advanceEmployeeToReview(page);
  const review=page.locator('[data-step-panel]:visible');
  await expect(review).toContainText('Display 86 Zoll · Whiteboard · Ausstattung nicht verfügbar');
  await expect(review).not.toContainText(id);await expect(review).not.toContainText(unknown);expect(fixture.writes).toHaveLength(0);
});


for (const language of ['de', 'en']) {
  test(`CO-297 calendar columns remain equal with long titles across all weekdays (${language})`, async ({ page }, testInfo) => {
    const fixture = await installProductionApplicationFixture(page);
    const title = 'L'.repeat(160);
    for (let index = 0; index < 7; index += 1) {
      const request = confirmedV2RequestFixture();
      request.id = `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
      request.status = 'Submitted';
      request.startsAt = `2099-06-${String(1 + index).padStart(2, '0')}T07:00:00.000Z`;
      request.endsAt = `2099-06-${String(1 + index).padStart(2, '0')}T08:00:00.000Z`;
      request.details.title = index === 0 ? title : `Meeting ${index}`;
      fixture.requests().unshift(request);
    }
    if (language === 'en') await page.addInitScript(() => localStorage.setItem('conference_language_v1', 'en'));
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').click();
    await page.getByRole('button', { name: language === 'de' ? 'Kalender' : 'Calendar', exact: true }).click();
    const events = page.locator('.calendar-event');
    await expect(events).toHaveCount(7);
    await expect(events.first()).toHaveAccessibleName(new RegExp(title));
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      const dimensions = await page.locator('.calendar-table').evaluate(table => ({
        widths: [...table.querySelectorAll('th')].map(cell => cell.getBoundingClientRect().width),
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
        overflowing: [...table.querySelectorAll('.calendar-event')].some(event =>
          event.getBoundingClientRect().right > event.closest('td').getBoundingClientRect().right + 1),
      }));
      expect(Math.max(...dimensions.widths) - Math.min(...dimensions.widths)).toBeLessThan(1);
      expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
      expect(dimensions.overflowing).toBe(false);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '09', state: 'populated-long-title-calendar', roles: ['employee'] });
    }
    await events.first().focus();
    await events.first().press('Enter');
    await expect(page.locator('[data-production-request-id="10000000-0000-4000-8000-000000000001"]')).toBeFocused();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(fixture.writes).toHaveLength(0);
  });
}

for (const language of ['de', 'en']) {
  test(`CO-305: successful submission retains its complete long-title notice without page overflow (${language})`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page);
    const title = 'W'.repeat(160);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await openEmployeeRoomStep(page, { title });
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
    await advanceEmployeeToReview(page);
    await page.getByRole('button', { name: 'Anfrage absenden' }).click();
    const notice = page.locator('[data-ux-submission-success]');
    await expect(notice).toBeFocused();
    if (language === 'en') {
      await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
      // Move focus as soon as the translated control is mounted, before any
      // queued focus callbacks. A later frame must not take it back.
      await page.evaluate(() => {
        const previous = document.querySelector('[data-ux-submission-success]');
        const observer = new MutationObserver(() => {
          const current = document.querySelector('[data-ux-submission-success]');
          if (!current || current === previous) return;
          observer.disconnect();
          current.querySelector('button').focus();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await page.getByRole('dialog').locator('#profileLanguage').selectOption('en');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await expect(notice.locator('strong')).toHaveText(language === 'de'
      ? 'Anfrage erfolgreich gesendet' : 'Request sent successfully');
    const close = notice.getByRole('button', { name: language === 'de' ? 'Schließen' : 'Close', exact: true });
    const card = page.locator(`[data-production-request-id="${REQUEST_ID}"]`);
    if (language === 'en') {
      await close.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect(close).toBeFocused();
    }
    await page.evaluate(() => document.fonts.ready);
    for (const width of [390, 683, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await expectSubmissionNoticeReflow(notice, title);
      await expectRequestCardReflow(card);
      await close.focus();
      await expect(close).toBeFocused();
      await expect(close).toBeInViewport({ ratio: 1 });
      await close.click({ trial: true });
      const bounds = await close.boundingBox();
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.writes[0]).toMatchObject({
      path: '/api/v1/application/requests',
      csrf: CSRF_TOKEN,
      body: { title },
    });
    await close.press('Enter');
    await expect(notice).toHaveCount(0);
    await expect(card).toBeFocused();
    await expect(card.locator('h3')).toHaveText(title);
    expect(fixture.writes).toHaveLength(1);
  });
}

for (const language of ['de', 'en']) for (const cancellationFails of [false, true]) {
  test(`CO-304 submission notice follows confirmed cancellation; failure=${cancellationFails}, language=${language}`, async ({ page }) => {
    const fixture = await installProductionApplicationFixture(page, {
      transitionError: cancellationFails ? { status: 503, code: 'UNAVAILABLE' } : null,
    });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await openEmployeeRoomStep(page);
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
    await advanceEmployeeToReview(page);
    await page.getByRole('button', { name: 'Anfrage absenden' }).click();
    const notice = page.locator('[data-ux-submission-success]');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Customer workshop');
    if (language === 'en') {
      await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
      await page.getByRole('dialog').locator('#profileLanguage').selectOption('en');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await expect(notice).not.toContainText(/reserviert|reserved/);
    const cancelLabel = language === 'de' ? 'Anfrage stornieren' : 'Cancel request';
    const dismissLabel = language === 'de' ? 'Anfrage beibehalten' : 'Keep request';
    const refreshLabel = language === 'de' ? 'Aktualisieren' : 'Refresh';
    const cancel = page.getByRole('button', { name: cancelLabel, exact: true });
    await cancel.click();
    await page.getByRole('dialog').getByRole('button', { name: dismissLabel, exact: true }).click();
    await expect(notice).toBeVisible();
    expect(fixture.writes).toHaveLength(1);
    await cancel.click();
    await page.getByRole('dialog').getByRole('button', { name: cancelLabel, exact: true }).click();
    await expect.poll(() => fixture.writes.length).toBe(2);
    await expect(page.locator('#toast')).toBeVisible();
    await expect(notice).toHaveCount(cancellationFails ? 1 : 0);
    await page.locator('[data-view="welcome"]').click();
    await page.locator('[data-view="requests"]').click();
    const expectedStatus = language === 'de'
      ? (cancellationFails ? 'Status: Zur Prüfung' : 'Status: Storniert')
      : (cancellationFails ? 'Status: Pending review' : 'Status: Cancelled');
    await expect(page.getByText(expectedStatus, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: refreshLabel, exact: true }).click();
    await expect(notice).toHaveCount(cancellationFails ? 1 : 0);
    expect(fixture.writes).toHaveLength(2);
  });
}

test('CO-304 a newly observed terminal status clears the matching submission notice', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await openEmployeeRoomStep(page);
  await page.getByRole('radio', { name: /Room A/ }).check();
  await page.getByRole('button', { name: 'Raumverfügbarkeit prüfen' }).click();
  await advanceEmployeeToReview(page);
  await page.getByRole('button', { name: 'Anfrage absenden' }).click();
  await expect(page.locator('[data-ux-submission-success]')).toBeVisible();
  fixture.requests()[0].status = 'Rejected';
  fixture.requests()[0].statusReason = 'Room unavailable for the requested schedule';
  fixture.requests()[0].version += 1;
  await page.getByRole('button', { name: 'Aktualisieren', exact: true }).click();
  await expect(page.getByText('Status: Abgelehnt', { exact: true })).toBeVisible();
  await expect(page.locator('[data-ux-submission-success]')).toHaveCount(0);
  expect(fixture.writes).toHaveLength(1);
});

for (const language of ['de', 'en']) {
  test(`CO-299: ${language} schedule errors identify their fields and preserve correction`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
    const status = page.locator('#productionEmployeeStatus');
    const assertField = async (control, text) => {
      await next.click();
      await expect(control).toBeFocused();
      await expect(control).toHaveAttribute('aria-invalid', 'true');
      await expect(control).toHaveAttribute('aria-describedby', /productionEmployeeStatus/);
      await expect(status).toContainText(text);
      const link = status.getByRole('link');
      await link.focus();
      await link.press('Enter');
      await expect(control).toBeFocused();
      await expect(page.locator('[data-step-panel="1"]')).toBeVisible();
      expect(fixture.requestEnvelopes).toHaveLength(0);
    };
    const title = page.locator('#productionTitle');
    await title.fill('');
    await assertField(title, language === 'de' ? 'Titel' : 'Title');
    await title.fill('Correction retained');
    await expect(title).not.toHaveAttribute('aria-invalid', 'true');
    await expect(status).toBeEmpty();
    const internal = page.locator('#productionInternal');
    for (const value of ['-1', '1.5', '501']) {
      await internal.fill(value);
      await assertField(internal, language === 'de' ? 'ganze Teilnehmendenzahl' : 'whole participant count');
    }
    await internal.fill('0');
    await assertField(internal, language === 'de' ? 'Gesamtzahl' : 'total participant count');
    await internal.fill('2');
    const end = page.locator('#productionEnd');
    await end.fill('08:00');
    await assertField(end, language === 'de' ? 'Ende muss nach' : 'end must be after');
    await end.fill('10:00');
    await next.click();
    await expect(page.locator('[data-step-panel="2"]')).toBeVisible();
    await expect(title).toHaveValue('Correction retained');
    await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
  });

  test(`CO-299: ${language} catering and allocation errors focus the affected values`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    catalog.catalog.costCenters = [{ id: 'operations', code: '471100', name: 'Operations', group: null }];
    const fixture = await installProductionApplicationFixture(page, { catalog, allocationRequired: true });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page, { internal: '5' });
    const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
    await next.click();
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability' }).click();
    await next.click();
    await next.click();
    const catering = page.locator('#productionCateringParticipants');
    await catering.fill('6');
    await next.click();
    await expect(catering).toBeFocused();
    await expect(catering).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#productionEmployeeStatus')).toContainText(language === 'de' ? '0 bis 5' : '0 to 5');
    await catering.fill('5');
    await next.click();
    const percent = page.locator('#productionAllocationPercent-0');
    await percent.fill('50');
    await next.click();
    await expect(percent).toBeFocused();
    await expect(percent).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#productionEmployeeStatus')).toContainText(language === 'de' ? 'zusammen genau 100 %' : 'total exactly 100%');
    await expect(page.locator('#productionAllocationCenter-0')).not.toHaveAttribute('aria-invalid', 'true');
    await percent.fill('100');
    await expect(percent).not.toHaveAttribute('aria-invalid', 'true');
    const center = page.locator('#productionAllocationCenter-0');
    await center.selectOption('');
    await next.click();
    await expect(center).toBeFocused();
    await expect(center).toHaveAttribute('aria-invalid', 'true');
    await expect(percent).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#productionEmployeeStatus')).toContainText(language === 'de' ? 'Kostenstelle' : 'cost center');
    expect(fixture.requestEnvelopes).toHaveLength(0);
    await center.selectOption('operations');
    await expect(center).not.toHaveAttribute('aria-invalid', 'true');
    await next.click();
    await expect(page.locator('[data-step-panel="6"]')).toBeVisible();
    expect(fixture.requestEnvelopes).toHaveLength(0);
  });
}

for (const language of ['de', 'en']) {
  test(`CO-300: ${language} cancellation clearly preserves the request until explicit confirmation`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page);
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').click();
    const cancel = page.getByRole('button', { name: language === 'de' ? 'Anfrage stornieren' : 'Cancel request', exact: true });
    await cancel.click();
    const dialog = page.getByRole('dialog');
    const keep = dialog.getByRole('button', { name: language === 'de' ? 'Anfrage beibehalten' : 'Keep request', exact: true });
    await expect(keep).toBeFocused();
    await keep.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(cancel).toBeFocused();
    expect(fixture.writes).toHaveLength(0);
    await cancel.click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(fixture.writes).toHaveLength(0);
  });
}

test('CO-300: switching language clears discarded-draft feedback and its live regions', async ({ page }) => {
  await installProductionApplicationFixture(page);
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="employee"]').click();
  await page.locator('#productionTitle').fill('Discarded draft');
  await page.getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Entwurf verwerfen', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('Entwurf wurde verworfen.');
  await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
  await page.getByRole('dialog').locator('#profileLanguage').selectOption('en');
  await expect(page.locator('#toast')).toBeEmpty();
  await expect(page.locator('#statusRegion')).toBeEmpty();
  await expect(page.locator('#alertRegion')).toBeEmpty();
});

for (const language of ['de', 'en']) {
  for (const combined of [false, true]) {
    test(`CO-310: ${language} personal list, calendar and counter stay separate from Manager scope (${combined})`, async ({ page }) => {
      const roles = ['employee', 'conference_manager', ...(combined ? ['tenant_admin'] : [])];
      const fixture = await installProductionApplicationFixture(page, { roles, ownRequestIds: [REQUEST_ID] });
      const own = confirmedV2RequestFixture();
      own.status = 'Submitted'; own.details.title = 'Own planning request';
      const foreign = structuredClone(own);
      foreign.id = '77777777-7777-4777-8777-777777777777';
      foreign.details.title = 'Other requester planning';
      fixture.replaceRequests([own, foreign]);
      await page.goto(`${ORIGIN}/`);
      if (language === 'en') {
        await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
        await page.locator('#profileLanguage').selectOption('en');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await expect(page.locator('.dashboard-grid').first()).toContainText(language === 'de' ? 'Offene Anfragen' : 'Open requests');
      await expect(page.locator('.dashboard-grid').first().locator('.kpi strong').first()).toHaveText('1');
      expect(fixture.requestListReads.every((scope) => scope === 'own')).toBe(true);
      await page.locator('[data-view="requests"]').click();
      await expect(page.locator('[data-production-request-id]')).toHaveCount(1);
      await expect(page.getByRole('heading', { name: own.details.title, exact: true })).toBeVisible();
      await page.getByRole('button', { name: language === 'de' ? 'Kalender' : 'Calendar', exact: true }).click();
      await expect(page.locator('.calendar-event')).toHaveCount(1);
      await page.locator('.calendar-event').focus();
      await page.locator('.calendar-event').press('Enter');
      await expect(page.locator(`[data-production-request-id="${REQUEST_ID}"]`)).toBeFocused();
      await page.locator('[data-view="manager"]').click();
      await expect(page.locator('[data-production-request-id]')).toHaveCount(2);
      expect(fixture.requestListReads.at(-1)).toBe(null);
      await page.locator('[data-view="welcome"]').click();
      await expect(page.locator('.dashboard-grid').first().locator('.kpi strong').first()).toHaveText('1');
      expect(fixture.requestListReads.at(-1)).toBe('own');
      await page.reload();
      await expect(page.locator('.dashboard-grid').first().locator('.kpi strong').first()).toHaveText('1');
      expect(fixture.writes).toHaveLength(0);
    });
  }
}

for (const language of ['de', 'en']) {
  test(`CO-311: day controls preserve Site-local dates, leap days, DST extents and focus in ${language}`, async ({ page, isMobile }, testInfo) => {
    await page.clock.setFixedTime(new Date('2028-02-29T23:30:00.000Z'));
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    catalog.catalog.sites.push({ id: 'new-york', name: 'New York', active: true, timeZone: 'America/New_York' });
    catalog.catalog.rooms.push({ ...catalog.catalog.rooms[0], id: 'room-new-york', siteId: 'new-york', name: 'New York room', capacity: 24 });
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalog });
    const source = confirmedV2RequestFixture();
    const transitions = [
      ['2028-03-25', '2028-03-26', '2028-03-27', '2028-03-26T00:30:00.000Z', '2028-03-26T02:30:00.000Z', 23],
      ['2028-10-28', '2028-10-29', '2028-10-30', '2028-10-29T00:30:00.000Z', '2028-10-29T02:30:00.000Z', 25],
    ];
    transitions.forEach(([, day, , startsAt, endsAt], index) => fixture.requests().push({
      ...source, id: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      startsAt, endsAt, details: { ...source.details, title: `DST ${day}` },
    }));
    fixture.requests().sort((a, b) => b.startsAt.localeCompare(a.startsAt) || a.id.localeCompare(b.id));
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: language === 'de' ? 'Raumplanung' : 'Room planning', exact: true }).click();
    const date = page.locator('#productionRoomPlanDate');
    const actions = page.locator('.room-plan-day-actions');
    const previous = actions.getByRole('button', { name: language === 'de' ? 'Voriger Tag' : 'Previous day', exact: true });
    const today = actions.getByRole('button', { name: language === 'de' ? 'Heute' : 'Today', exact: true });
    const next = actions.getByRole('button', { name: language === 'de' ? 'Nächster Tag' : 'Next day', exact: true });
    await expect(date).toHaveValue('2028-03-01');
    await previous.focus();
    await previous.press('Enter');
    await expect(date).toHaveValue('2028-02-29');
    await expect(previous).toBeFocused();
    await previous.press('Enter');
    await expect(date).toHaveValue('2028-02-28');
    if (isMobile) await next.tap();
    else await next.click();
    await expect(date).toHaveValue('2028-02-29');
    await today.click();
    await expect(date).toHaveValue('2028-03-01');
    await page.locator('#productionRoomPlanSite').selectOption('new-york');
    await today.click();
    await expect(date).toHaveValue('2028-02-29');
    await expect(page.getByRole('status').filter({ hasText: 'America/New_York' })).toBeVisible();
    await expect(page.getByRole('rowheader').filter({ hasText: 'New York room' }))
      .toContainText(language === 'de' ? 'Kapazität: 24' : 'Capacity: 24');
    await date.fill('');
    await date.dispatchEvent('change');
    await expect(date).toHaveAttribute('aria-invalid', 'true');
    await expect(date).toBeFocused();
    await previous.click();
    await expect(date).toHaveValue('');
    await expect(page.locator('[data-room-plan-body]')).toBeEmpty();
    await today.click();
    await expect(date).toHaveValue('2028-02-29');
    await expect(date).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#managerRoomPlanError')).toBeEmpty();
    await page.locator('#productionRoomPlanSite').selectOption('berlin');
    await page.getByRole('radio', { name: language === 'de' ? 'Zeitplan' : 'Timeline', exact: true }).check();
    for (const [before, day, after, , , hours] of transitions) {
      await date.fill(before);
      await date.dispatchEvent('change');
      await next.focus();
      await next.press('Enter');
      await expect(next).toBeFocused();
      await expect(date).toHaveValue(day);
      const booking = page.locator('.manager-timeline-chart').getByRole('button', { name: new RegExp(`DST ${day}`) });
      await expect(booking).toBeVisible();
      expect(await booking.evaluate((node) => Number.parseFloat(node.style.getPropertyValue('--timeline-width'))))
        .toBeCloseTo(2 / hours * 100, 8);
      await expect(page.locator('.manager-timeline-ticks span')).toHaveCount(5);
      await booking.focus();
      await booking.press('Enter');
      await expect(page.locator('#managerRoomPlanPreview').getByRole('heading')).toBeFocused();
      await next.click();
      await expect(date).toHaveValue(after);
      await expect(page.locator('#managerRoomPlanPreview')).toBeHidden();
      await expect(page.locator('.manager-timeline-chart button')).toHaveCount(0);
      await previous.click();
      await expect(date).toHaveValue(day);
      await expect(booking).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '15', state: 'site-local-day-controls', roles: ['employee', 'conference_manager'] });
    expect(fixture.writes).toHaveLength(0);
    expect(fixture.workflowWrites).toHaveLength(0);
  });

  test(`CO-311: short, overlapping and overnight bookings have keyboard, pointer and touch previews in ${language}`, async ({ page, isMobile }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    catalog.catalog.rooms.push({ ...catalog.catalog.rooms[0], id: 'room-empty', name: 'Empty room' });
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalog });
    const source = confirmedV2RequestFixture();
    const day = futureDate();
    const nextDay = new Date(Date.parse(`${day}T12:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
    const local = (date, time) => productionUtcInstant(date, time, 'Europe/Berlin');
    const longTitle = `Quarter-hour ${'Long title '.repeat(8)}`;
    const periods = [
      [longTitle, local(day, '10:00'), local(day, '10:15')],
      ['Half-hour', local(day, '10:00'), local(day, '10:30')],
      ['One hour', local(day, '10:00'), local(day, '11:00')],
      ['Overnight', local(day, '23:30'), local(nextDay, '01:00')],
      ['Evening', local(day, '20:00'), local(day, '21:00')],
    ];
    periods.forEach(([title, startsAt, endsAt], index) => fixture.requests().push({
      ...source, id: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      startsAt, endsAt, internalParticipants: 3, externalParticipants: 2, details: { ...source.details, title },
    }));
    fixture.requests().sort((a, b) => b.startsAt.localeCompare(a.startsAt) || a.id.localeCompare(b.id));
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: language === 'de' ? 'Raumplanung' : 'Room planning', exact: true }).click();
    const date = page.locator('#productionRoomPlanDate');
    await date.fill(day);
    await date.dispatchEvent('change');
    const preview = page.locator('#managerRoomPlanPreview');
    await expect(preview).toBeHidden();
    await expect(page.getByRole('table')).toContainText(longTitle);
    await expect(page.getByRole('rowheader').filter({ hasText: 'Room A' }).first())
      .toContainText(language === 'de' ? 'Kapazität: 12' : 'Capacity: 12');
    await page.getByRole('radio', { name: language === 'de' ? 'Zeitplan' : 'Timeline', exact: true }).check();
    const timeline = page.locator('.manager-timeline-chart');
    const entries = timeline.locator('button');
    await expect(entries).toHaveCount(5);
    await expect(timeline).toContainText('Empty room');
    await expect(timeline.locator('.room-plan-room-capacity')).toHaveText(Array(2).fill(language === 'de' ? 'Kapazität: 12' : 'Capacity: 12'));
    const quarter = timeline.getByRole('button', { name: new RegExp('Quarter-hour') });
    const half = timeline.getByRole('button', { name: /Half-hour/ });
    const hour = timeline.getByRole('button', { name: /One hour/ });
    const widths = await Promise.all([quarter, half, hour].map((entry) => entry.evaluate((node) => node.getBoundingClientRect().width)));
    expect(widths[1] / widths[0]).toBeCloseTo(2, 1);
    expect(widths[2] / widths[0]).toBeCloseTo(4, 1);
    await quarter.focus();
    await expect(preview.getByRole('heading')).toHaveText(longTitle);
    await expect(quarter).toBeFocused();
    await expect(quarter).toHaveAttribute('aria-expanded', 'true');
    await expect(preview).toContainText('Room A');
    await expect(preview).toContainText('10:15');
    for (const [label, count] of [
      [language === 'de' ? 'Teilnehmende' : 'Participants', '5'],
      [language === 'de' ? 'Interne Teilnehmende' : 'Internal participants', '3'],
      [language === 'de' ? 'Externe Teilnehmende' : 'External participants', '2'],
    ]) {
      await expect(preview.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')).toHaveText(count);
    }
    await attachCustomerScreenEvidence(page, testInfo, { screen: '15', state: 'keyboard-preview', roles: ['employee', 'conference_manager'] });
    await page.keyboard.press('Enter');
    await expect(preview.getByRole('heading')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(quarter).toBeFocused();
    if (!isMobile) {
      await half.hover();
      await expect(preview.getByRole('heading')).toHaveText('Half-hour');
    }
    if (isMobile) await hour.tap();
    else await hour.click();
    await expect(preview.getByRole('heading')).toHaveText('One hour');
    await expect(preview.getByRole('heading')).toBeFocused();
    await preview.getByRole('button', { name: language === 'de' ? 'Vorschau schließen' : 'Close preview' }).click();
    await expect(hour).toBeFocused();
    await expect(preview).toBeHidden();
    await page.locator('#productionRoomPlanWindow').selectOption('WORK');
    await expect(entries).toHaveCount(3);
    await expect(timeline).toContainText(language === 'de' ? 'außerhalb' : 'outside');
    await expect(quarter).toHaveAttribute('style', /--timeline-width: 2.5%/);
    await expect(timeline.locator('.manager-timeline-ticks span')).toHaveCount(11);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const ticks = await timeline.locator('.manager-timeline-ticks span').evaluateAll((nodes) => nodes.map((node) => {
        const { left, right } = node.getBoundingClientRect();
        return { left, right };
      }));
      expect(ticks.every((tick, index) => index === 0 || tick.left >= ticks[index - 1].right)).toBe(true);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '15', state: 'work-window-timeline', roles: ['employee', 'conference_manager'] });
    }
    await date.fill(nextDay);
    await date.dispatchEvent('change');
    await expect(entries).toHaveCount(0);
    await page.locator('#productionRoomPlanWindow').selectOption('DAY');
    await expect(entries).toHaveCount(1);
    await timeline.getByRole('button', { name: /Overnight/ }).click();
    await expect(preview).toContainText('01:00');
    await preview.getByRole('button', { name: language === 'de' ? 'Anfrage öffnen' : 'Open request' }).click();
    await expect(page.locator('[data-production-request-id="66666666-6666-4666-8666-000000000003"]')).toBeFocused();
    expect(fixture.workflowWrites).toHaveLength(0);
  });
}

for (const language of ['de', 'en']) {
  test(`CO-318: report room scope, complete totals, unavailable source and reset remain consistent in ${language}`, async ({ page }, testInfo) => {
    await page.clock.setFixedTime(new Date(reportAsOf));
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    catalog.catalog.rooms.push({ ...catalog.catalog.rooms[0], id: 'room-b', name: 'Second room' });
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], catalog });
    const first = { ...confirmedV2RequestFixture(reportBookingDate), id: '66666666-6666-4666-8666-000000000000' };
    const second = { ...first, id: '66666666-6666-4666-8666-000000000001', roomId: 'room-b',
      internalParticipants: 4, endsAt: new Date(Date.parse(first.startsAt) + 1800000).toISOString(),
      pricing: { ...first.pricing, room: { ...first.pricing.room, id: 'room-b', name: 'Second room' } } };
    const pending = { ...first, id: '66666666-6666-4666-8666-000000000002', status: 'Submitted' };
    fixture.requests().push(first, second, pending);
    let unavailable = false;
    let empty = false;
    await page.route(`${ORIGIN}/api/v1/application/reports/requests?**`, async (route) => {
      if (unavailable) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE' } }) });
        return;
      }
      const url = new URL(route.request().url());
      const fromInclusive = url.searchParams.get('from');
      const toExclusive = url.searchParams.get('to');
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        schemaVersion: 2, asOf: reportAsOf,
        range: { field: 'startsAt', fromInclusive, toExclusive, timeZone: 'UTC' },
        requests: empty ? [] : fixture.requests().filter((value) => value.startsAt >= fromInclusive && value.startsAt < toExclusive),
        page: { limit: 10, complete: true, nextCursor: null },
      }) });
    });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Reports', exact: true }).click();
    const results = page.locator('[data-report-content]');
    const metrics = results.locator('.manager-report-metrics .kpi strong');
    await expect(metrics).toHaveText(['3', '2', '6', language === 'de' ? '1,5' : '1.5', '0']);
    await expect(results).toContainText('Europe/Berlin');
    await expect(results).toContainText(language === 'de' ? '1 offener Vorgang' : '1 open request');
    await page.locator('#managerReportRoom').selectOption('room-b');
    await expect(metrics).toHaveText(['1', '1', '4', language === 'de' ? '0,5' : '0.5', '0']);
    const table = results.getByRole('table', { name: language === 'de' ? 'Raumauslastung' : 'Room utilisation', exact: true });
    await expect(table).toContainText('Second room');
    await expect(table).not.toContainText('Room A');
    await expect(results).toContainText(language === 'de' ? 'Gesamtergebnis: 1 Vorgang' : 'Complete result: 1 request');
    unavailable = true;
    const load = page.getByRole('button', { name: language === 'de' ? 'Bericht laden' : 'Load report', exact: true });
    await load.click();
    await expect(results.getByRole('alert')).toBeVisible();
    await expect(metrics).toHaveCount(0);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '16', state: 'source-unavailable', roles: ['employee', 'conference_manager'] });
    await expect(page.locator('#managerReportRoom')).toBeEnabled();
    await page.locator('#managerReportRoom').selectOption('');
    await expect(results.getByRole('alert')).toBeVisible();
    await expect(page.locator('#managerReportRoom')).toBeEnabled();
    unavailable = false;
    await page.locator('#managerReportRoom').selectOption('room-b');
    await expect(metrics).toHaveText(['1', '1', '4', language === 'de' ? '0,5' : '0.5', '0']);
    empty = true;
    await load.click();
    await expect(metrics).toHaveText(['0', '0', '0', '0', '0']);
    await expect(page.locator('#managerReportRoom')).toHaveValue('room-b');
    empty = false;
    const reset = page.getByRole('button', { name: language === 'de' ? 'Alle Filter zurücksetzen' : 'Reset all filters', exact: true });
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(metrics).toHaveText(['3', '2', '6', language === 'de' ? '1,5' : '1.5', '0']);
    await expect(page.locator('#managerReportRoom')).toHaveValue('');
    await expect(reset).toBeFocused();
    await expect(page.locator('#managerReportDate')).toHaveValue('2027-01-01');
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(results.locator('.manager-report-metrics')).toBeVisible();
      await attachCustomerScreenEvidence(page, testInfo, { screen: '16', state: 'complete-after-reset', roles: ['employee', 'conference_manager'] });
    }
    expect(fixture.writes).toHaveLength(0);
  });
}

for (const language of ['de', 'en']) {
  test(`CO-309: Welcome uses one greeting and Administration opens its editor directly in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    await page.goto(`${ORIGIN}/`);
    await expect(page.locator('.welcome-hero')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.locator('.welcome-hero h2')).toHaveCount(0);
    await expect(page.locator('.welcome-hero')).toHaveAttribute('aria-labelledby', 'viewTitle');
    const subtitle = await page.locator('#viewSubtitle').textContent();
    await expect(page.getByText(subtitle, { exact: true })).toHaveCount(1);
    await attachCustomerScreenEvidence(page, testInfo, { screen: '01', state: 'welcome', roles: ['employee', 'conference_manager'],
        name: `welcome-${language}`, surface: page });
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    const name = language === 'de' ? 'Business-Einstellungen' : 'Business settings';
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    const rooms = page.getByRole('navigation', { name, exact: true }).getByRole('button', { name: language === 'de' ? 'Räume' : 'Rooms', exact: true });
    await expect(rooms).toHaveAttribute('aria-current', 'page');
    await rooms.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('#viewTitle')).toBeFocused();
    await expect(page.locator('[data-manager-business-settings-root]')).toBeVisible();
  });
}

for (const language of ['de', 'en']) {
  test(`CO-316: profile is read-only and help never simulates contact delivery in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    const displayName = `Alex ${'Long family name '.repeat(5)}`.trim();
    await page.route(`${ORIGIN}/api/v1/application/profile`, (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(applicationProjectionPayload(new URL(route.request().url()), { displayName })),
    }));
    await page.goto(`${ORIGIN}/`);
    await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
    const profile = page.getByRole('dialog');
    await expect(profile.getByRole('heading', { name: language === 'de' ? 'Persönliche Angaben' : 'Personal details' })).toBeVisible();
    await expect(profile.locator('dd').first()).toHaveText(displayName);
    await expect(profile.locator('dd').nth(1)).toHaveText('Conference Manager');
    await expect(profile.locator('input')).toHaveCount(0);
    await expect(profile.locator('select')).toHaveCount(1);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(profile.getByRole('button', { name: language === 'de' ? 'Abmelden' : 'Logout', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '10', state: 'read-only-profile', roles: ['employee', 'conference_manager'],
        name: `profile-${language}-${width}`, surface: profile });
    }
    await profile.getByRole('button', { name: language === 'de' ? 'Hilfe & Kontakt' : 'Help & contact', exact: true }).click();
    const help = page.getByRole('dialog', { name: language === 'de' ? 'Hilfe & Kontakt' : 'Help & contact', exact: true });
    await expect(help).toBeVisible();
    const send = help.getByRole('button', { name: language === 'de' ? 'Nachricht senden' : 'Send message' });
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute('aria-describedby', 'helpContactUnavailable');
    await expect(help.locator('#helpContactUnavailable')).toContainText(language === 'de' ? 'nicht versendet' : 'cannot currently be sent');
    await send.evaluate((node) => { node.click(); node.click(); });
    await expect(help).toBeVisible();
    const search = help.locator('#helpSearch');
    await search.fill('no-result-xyz');
    await expect(help.locator('details:visible')).toHaveCount(0);
    await expect(help.getByRole('status')).toContainText('0');
    await search.fill(language === 'de' ? 'verbindlich' : 'binding');
    await expect(help.locator('details:visible')).toHaveCount(1);
    const summary = help.locator('details:visible summary');
    await summary.focus(); await page.keyboard.press('Enter');
    await expect(help.locator('details:visible')).toHaveAttribute('open', '');
    await expect(help.locator('details:visible p')).toContainText(language === 'de' ? 'Bestätigung' : 'confirmation');
    await search.fill('');
    await expect(help.locator('details:visible')).toHaveCount(4);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await search.scrollIntoViewIfNeeded();
      await attachCustomerScreenEvidence(page, testInfo, { screen: '11', state: 'contact-explicitly-unavailable', roles: ['employee', 'conference_manager'],
        name: width === 1366 ? `help-${language}` : `help-${language}-${width}`, surface: help });
      const unavailable = help.locator('#helpContactUnavailable');
      await unavailable.scrollIntoViewIfNeeded();
      await expect(unavailable).toBeInViewport({ ratio: 1 });
      await expect(send).toBeInViewport({ ratio: 1 });
      await attachCustomerScreenEvidence(page, testInfo, { screen: '11', state: 'contact-unavailability-explanation', roles: ['employee', 'conference_manager'],
        name: `help-contact-${language}-${width}`, surface: help });
    }
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    expect(fixture.writes).toHaveLength(0);
  });
}


for (const language of ['de', 'en']) {
  test(`CO-317: missing public guest data is explicit and keyboard focus returns in ${language}`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page);
    fixture.requests().push(confirmedRequestFixture());
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="requests"]').click();
    const trigger = page.getByRole('button', { name: language === 'de' ? 'Gästeinformationen' : 'Guest information', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('.guest-information-section')).toHaveCount(3);
    await expect(dialog).toContainText(language === 'de' ? 'Nicht veröffentlicht' : 'Not published');
    await expect(dialog).not.toContainText(REQUEST_ID);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '12', state: 'public-values-not-published', roles: ['employee'],
        name: width === 1366 ? `guest-dialog-${language}` : `guest-dialog-${language}-${width}`, surface: dialog });
    }
    const print = dialog.getByRole('button', { name: language === 'de' ? 'Drucken / Als PDF speichern' : 'Print / Save as PDF' });
    await print.focus();
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect(print).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(fixture.writes).toHaveLength(0);
  });
  for (const changedStatus of ['Confirmed', 'Cancelled']) {
    test(`CO-317: dialog print refuses an outdated ${changedStatus} booking in ${language}`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const fixture = await installProductionApplicationFixture(page);
      const request = confirmedRequestFixture();
      fixture.requests().push(request);
      await page.goto(`${ORIGIN}/`);
      await page.locator('[data-view="requests"]').click();
      await page.getByRole('button', { name: language === 'de' ? 'Gästeinformationen' : 'Guest information', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      // Change authoritative server state after the guest dialog has opened.
      fixture.replaceRequests([{ ...request, version: 2, status: changedStatus,
        startsAt: request.startsAt.replace('T07:', 'T09:'), endsAt: request.endsAt.replace('T08:', 'T10:') }]);
      const popupPromise = page.waitForEvent('popup');
      await dialog.getByRole('button', { name: language === 'de' ? 'Drucken / Als PDF speichern' : 'Print / Save as PDF' }).click();
      const popup = await popupPromise;
      await expect.poll(() => popup.isClosed()).toBe(true);
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(language === 'de'
        ? 'Der Vorgang wurde zwischenzeitlich geändert. Laden Sie die Daten erneut.'
        : 'The request changed concurrently. Refresh the data.', { exact: true })).toBeVisible();
      expect(fixture.writes).toHaveLength(0);
    });
  }
}


test('CO-310 CO-301: repeated-request recovery stays personal for a combined Manager role', async ({ page }) => {
  const fixture = await failRepeatedRequest(page, {
    roles: ['employee', 'conference_manager'], ownRequestIds: [REPEAT_SOURCE_ID],
  });
  const foreign = confirmedV2RequestFixture();
  fixture.requests().push({ ...foreign, id: '88888888-8888-4888-8888-888888888888',
    details: { ...foreign.details, title: 'Other employee private request' } });
  await page.getByRole('button', { name: 'Ergebnis in Meine Anfragen prüfen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Meine Anfragen', exact: true });
  await expect(dialog).toContainText('Updated conference');
  await expect(dialog).not.toContainText('Other employee private request');
  expect(fixture.requestListReads.at(-1)).toBe('own');
  expect(fixture.requestEnvelopes).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#productionTitle')).toHaveValue('Edited repeated request');
});

for (const language of ['de', 'en']) {
  test(`CO-308 ${language}: single-day defaults and explicit multi-day drafts survive reload`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    const endDate = page.locator('#productionEndDate');
    await expect(endDate).toBeHidden();
    await expect(endDate).toHaveValue(futureDate());
    await page.locator('#productionMultiDay').check();
    await endDate.fill(futureDate(16));
    await page.locator('#productionDate').fill(futureDate(15));
    await expect(endDate).toHaveValue(futureDate(16));
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('conference_server_request_draft_v1'))?.draft?.endDate))
      .toBe(futureDate(16));
    await page.reload();
    await page.locator('[data-view="employee"]').click();
    await expect(page.locator('#productionMultiDay')).toBeChecked();
    await expect(endDate).toBeVisible();
    await expect(endDate).toHaveValue(futureDate(16));
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '02', state: 'schedule', roles: ['employee'],
        name: `schedule-${language}-${width}`, surface: page });
    }
    await page.locator('#productionMultiDay').uncheck();
    await expect(endDate).toHaveValue(futureDate(15));
    await expect(endDate).toBeHidden();
  });

  test(`CO-308 ${language}: room selection does not steal focus from the next search edit`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    await installProductionApplicationFixture(page);
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page);
    await page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true }).click();
    await page.evaluate(() => {
      const choice = document.querySelector('input[name="productionRoomChoice"][value="room-a"]');
      choice.checked = true;
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#productionRoomSearch').focus();
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const search = page.locator('#productionRoomSearch');
    await expect(search).toBeFocused();
    await search.fill('No matching room');
    await expect(search).toHaveValue('No matching room');
    await expect(page.locator('[data-step-panel="2"] [data-room-id]:visible')).toHaveCount(1);
    await expect(page.getByRole('radio', { name: /Room A/ })).toBeChecked();
  });

  test(`CO-308 ${language}: room filters preserve selection and collapsed catering reveals invalid quantities`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const catalog = catalogPayload();
    const first = catalog.catalog.rooms[0];
    catalog.catalog.rooms = Array.from({ length: 10 }, (_, index) => ({ ...first,
      id: index ? `room-${index}` : first.id, name: index ? `Meeting room ${index}` : first.name,
      capacity: index === 9 ? 1 : 12 })).sort((a, b) => a.id.localeCompare(b.id));
    catalog.catalog.cateringItems = [{ id: 'coffee', name: 'Coffee', description: null, active: true,
      order: 1, price: { amountMinor: 200, currency: 'EUR' }, siteIds: [], roomIds: [] }];
    const fixture = await installProductionApplicationFixture(page, { catalog });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page, { internal: '3' });
    const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
    await next.click();
    await page.locator('#productionRoomSuitable').check();
    await expect(page.locator('[data-step-panel="2"] [data-room-id]:visible')).toHaveCount(9);
    await page.getByRole('radio', { name: /Room A/ }).check();
    await page.locator('#productionRoomSearch').fill('No matching room');
    await expect(page.locator('[data-step-panel="2"] [data-room-id]:visible')).toHaveCount(1);
    await expect(page.getByRole('radio', { name: /Room A/ })).toBeChecked();
    expect(await page.locator('.request-action-bar').evaluate(node => Boolean(
      node.compareDocumentPosition(document.querySelector('[data-step-panel="2"]')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    for (const width of [390, 768, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await attachCustomerScreenEvidence(page, testInfo, { screen: '03', state: 'filtered-room-selection', roles: ['employee'],
        name: `room-selection-${language}-${width}`, surface: page });
    }
    await page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability', exact: true }).click();
    await next.click(); await next.click();
    const offers = page.locator('[data-catering-options]');
    await expect(offers).not.toHaveAttribute('open', '');
    await offers.locator(':scope > summary').click();
    const quantity = offers.locator('input[type="number"]').first();
    await quantity.fill('1001');
    await offers.locator(':scope > summary').click();
    await next.click();
    await expect(quantity).toBeFocused();
    await expect(quantity).toHaveAttribute('aria-invalid', 'true');
    await quantity.fill('2');
    await offers.locator(':scope > summary').click();
    await next.click();
    await expect(page.locator('[data-step-panel="5"]')).toBeVisible();
    await page.getByRole('button', { name: language === 'de' ? 'Zurück' : 'Back', exact: true }).click();
    await expect(quantity).toHaveValue('2');
    expect(fixture.requestEnvelopes).toHaveLength(0);
  });
}


for (const language of ['de', 'en']) {
  test(`CO-306 Manager drafts guard settings, tabs, refresh, global navigation and language (${language})`, async ({ page }, testInfo) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    const rooms = page.getByRole('button', { name: language === 'de' ? 'Räume' : 'Rooms', exact: true });
    const services = page.getByRole('button', { name: language === 'de' ? 'Services & Ausstattung' : 'Services & equipment', exact: true });
    await page.locator('#manager-rooms-search').fill('No match');
    await services.click();
    await expect(page.locator('dialog')).toHaveCount(0);
    await rooms.click();
    const name = page.locator('#manager-room-name-0');
    await expect(name).toHaveValue('Room A');
    await attachCustomerScreenEvidence(page, testInfo, { screen: '17', state: 'room-editor-before-edit', roles: ['employee', 'conference_manager'] });
    await name.fill('Room draft stays private');
    expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    const dialog = page.locator('dialog[aria-labelledby="managerUnsavedTitle"]');
    const stay = dialog.getByRole('button', { name: language === 'de' ? 'Hier bleiben' : 'Stay here' });
    for (const target of [services, page.locator('#managerTab-REPORTS'),
      page.getByRole('button', { name: language === 'de' ? 'Aktualisieren' : 'Refresh', exact: true }),
      page.locator('[data-view="welcome"]')]) {
      await target.click();
      await expect(dialog).toBeVisible();
      await expect(stay).toBeFocused();
      if (target === services) await attachCustomerScreenEvidence(page, testInfo, { screen: '17', state: 'unsaved-navigation-dialog', roles: ['employee', 'conference_manager'] });
      await page.keyboard.press('Escape');
      await expect(name).toHaveValue('Room draft stays private');
      await expect(page.locator('#managerTab-ADMIN')).toHaveAttribute('aria-selected', 'true');
    }
    await page.locator('#primaryNavigation button[aria-haspopup="dialog"]').click();
    await page.locator('#profileLanguage').selectOption(language === 'de' ? 'en' : 'de');
    await expect(stay).toBeFocused();
    await stay.click();
    await expect(page.locator('#profileLanguage')).toHaveValue(language);
    await page.locator('dialog[aria-labelledby="profileTitle"]')
      .getByRole('button', { name: language === 'de' ? 'Schließen' : 'Close', exact: true }).click();
    await expect(name).toHaveValue('Room draft stays private');
    expect(await page.evaluate(() => Object.values(localStorage).some((value) => value.includes('Room draft stays private')))).toBe(false);
    await services.click();
    await dialog.getByRole('button', { name: language === 'de' ? 'Änderungen verwerfen' : 'Discard changes' }).click();
    await rooms.click();
    await expect(name).toHaveValue('Room A');
    expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    expect(fixture.locationWrites).toHaveLength(0);
    expect(fixture.catalogueWrites).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`CO-306 partial room and price saves keep independent drafts and revisions (${language})`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    const name = page.locator('#manager-room-name-0');
    const price = page.locator('#manager-room-price-amount-0');
    const save = page.getByRole('button', { name: language === 'de' ? 'Speichern' : 'Save', exact: true });
    const savePrice = page.getByRole('button', { name: language === 'de' ? 'Raumpreis speichern' : 'Save room price', exact: true });
    await name.fill('First saved room'); await price.fill('12.50');
    await save.click();
    await expect(page.locator('form').first()).not.toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => fixture.locationWrites.length).toBe(1);
    await expect(price).toHaveValue('12.50');
    expect(fixture.catalogueWrites).toHaveLength(0);
    expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await name.fill('Second unsaved room');
    await savePrice.click();
    await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
    await expect(savePrice).toBeEnabled();
    await expect(name).toHaveValue('Second unsaved room');
    expect(fixture.catalogueWrites[0].body.catalogue.roomPrices).toEqual([
      { roomId: 'room-a', price: { amountMinor: 1250, currency: 'EUR' } },
    ]);
    expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await save.click();
    await expect.poll(() => fixture.locationWrites.length).toBe(2);
    await expect(save).toBeEnabled();
    await expect(name).toHaveValue('Second unsaved room');
    expect(fixture.locationWrites.map((write) => write.body.expectedRevision)).toEqual([1, 2]);
    await page.locator('[data-view="welcome"]').click();
    await expect(page.locator('#welcomeHeading')).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
  });

  for (const first of ['csv', 'save']) {
    test(`CO-306 Manager CSV ownership survives ${first}-first price completion (${language})`, async ({ page }, testInfo) => {
      await page.addInitScript((value) => localStorage.setItem('conference_language_v1', value), language);
      const fixture = await installProductionApplicationFixture(page, {
        roles: ['employee', 'conference_manager'], holdCatalogueSave: true,
      });
      let releaseCsv;
      const csvGate = new Promise((resolve) => { releaseCsv = resolve; });
      const operations = [], downloads = [];
      const documentValue = { schemaVersion: 1, type: 'rooms', rows: [] };
      page.on('download', (download) => downloads.push(download));
      await page.route(/\/api\/v1\/tenant\/settings\/locations\/bulk\/rooms\/(template|export|validate)$/, async (route) => {
        const operation = new URL(route.request().url()).pathname.split('/').at(-1);
        operations.push({ operation, method: route.request().method() });
        await csvGate;
        if (operation === 'validate') { await route.fallback(); return; }
        await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(operation === 'template' ? documentValue : { revision: 1, document: documentValue }) });
      });
      await page.goto(`${ORIGIN}/`);
      await page.locator('[data-view="manager"]').click();
      await page.getByRole('tab', { name: 'Administration', exact: true }).click();
      const price = page.locator('#manager-room-price-amount-0');
      const savePrice = page.getByRole('button', { name: language === 'de' ? 'Raumpreis speichern' : 'Save room price', exact: true });
      const bulk = page.locator('[data-manager-business-settings-root] [data-tenant-bulk-transfer]');
      const template = bulk.getByRole('button', { name: language === 'de' ? 'Vorlage herunterladen' : 'Download template', exact: true });
      const exportButton = bulk.getByRole('button', { name: language === 'de' ? 'Aktuellen Stand exportieren' : 'Export current revision', exact: true });
      const validate = bulk.getByRole('button', { name: language === 'de' ? 'Datei prüfen' : 'Validate file', exact: true });
      const apply = bulk.getByRole('button', { name: language === 'de' ? 'Geprüfte Änderungen anwenden' : 'Apply validated changes', exact: true });
      await price.fill('13.50');
      await bulk.locator('input[type="file"]').setInputFiles({ name: 'rooms.csv', mimeType: 'text/csv', buffer: Buffer.from('"id"\r\n') });
      await expect(apply).toBeDisabled();
      await template.click(); await exportButton.click(); await validate.click();
      await expect.poll(() => operations.length).toBe(3);
      await savePrice.click();
      await expect.poll(() => fixture.catalogueWrites.length).toBe(1);
      await expect(price.locator('xpath=ancestor::form')).toHaveAttribute('aria-busy', 'true');
      const phases = [];
      const states = () => bulk.locator('button').evaluateAll((buttons) => buttons.map((button) => button.disabled));
      expect(await states()).toEqual([true, true, true, true]);
      if (first === 'save') {
        fixture.releaseCatalogueSave();
        await expect(savePrice).toBeEnabled();
        await expect(template).toBeDisabled(); await expect(exportButton).toBeDisabled(); await expect(apply).toBeDisabled();
        phases.push({ phase: 'save-complete-csv-pending', disabled: await states() });
      }
      releaseCsv();
      await expect.poll(() => downloads.length).toBe(2);
      await expect(bulk.getByRole('status')).toContainText(language === 'de' ? 'gültig und enthält Änderungen' : 'valid and contains changes');
      if (first === 'csv') {
        expect(await states()).toEqual([true, true, true, true]);
        phases.push({ phase: 'csv-complete-save-pending', disabled: await states() });
        fixture.releaseCatalogueSave();
        await expect(savePrice).toBeEnabled();
      }
      for (const control of [template, exportButton, validate, apply]) await expect(control).toBeEnabled();
      phases.push({ phase: 'both-complete', disabled: await states() });
      expect(downloads.map((download) => download.suggestedFilename()).sort())
        .toEqual(['rooms-revision-1.csv', 'rooms-template.csv']);
      for (const control of [template, exportButton]) {
        await control.focus(); await expect(control).toBeFocused();
        const nextDownload = page.waitForEvent('download');
        await page.keyboard.press('Enter');
        const downloaded = await nextDownload;
        const bytes = await readFile(await downloaded.path());
        expect(bytes.toString('utf8')).toMatch(/^"id","siteId","name",/);
      }
      expect(operations).toEqual([
        { operation: 'template', method: 'GET' }, { operation: 'export', method: 'GET' },
        { operation: 'validate', method: 'POST' }, { operation: 'template', method: 'GET' },
        { operation: 'export', method: 'GET' },
      ]);
      const expectedCatalogue = structuredClone(catalogueSettingsPayload().catalogue);
      expectedCatalogue.roomPrices = [{ roomId: 'room-a', price: { amountMinor: 1350, currency: 'EUR' } }];
      expect(fixture.catalogueWrites).toEqual([{ csrf: CSRF_TOKEN,
        body: { schemaVersion: 1, expectedRevision: 1, catalogue: expectedCatalogue } }]);
      await apply.click();
      await expect.poll(() => fixture.bulkWrites.length).toBe(2);
      expect(fixture.bulkWrites).toEqual([
        { path: '/api/v1/tenant/settings/locations/bulk/rooms/validate', csrf: CSRF_TOKEN, body: { document: documentValue } },
        { path: '/api/v1/tenant/settings/locations/bulk/rooms/apply', csrf: CSRF_TOKEN,
          body: { receiptId: 'bulk-receipt-1', document: documentValue } },
      ]);
      await expect(bulk.locator('input[type="file"]')).toHaveValue('');
      await expect(price).toBeEnabled();
      await expect(price).toHaveValue('13.50');
      await expect(apply).toBeDisabled();
      expect(fixture.locationWrites).toHaveLength(0);
      expect(fixture.catalogueWrites).toHaveLength(1);
      expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
      await testInfo.attach('manager-csv-mutation-order', {
        body: Buffer.from(JSON.stringify({ language, first, phases, downloads: downloads.map((entry) => entry.suggestedFilename()),
          operations, catalogueWrites: fixture.catalogueWrites.length, bulkWrites: fixture.bulkWrites.length })),
        contentType: 'application/json',
      });
    });
  }
}

test('CO-306 pending room save prevents concurrent writes and conflict retains the exact draft', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, {
    roles: ['employee', 'conference_manager'], holdLocationSave: true, locationSaveError: { currentRevision: 2 },
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration', exact: true }).click();
  const name = page.locator('#manager-room-name-0');
  const save = page.getByRole('button', { name: 'Speichern', exact: true });
  await name.fill('Keep the conflicting edit'); await save.click();
  await expect.poll(() => fixture.locationWrites.length).toBe(1);
  await expect(name).toBeDisabled(); await expect(save).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Raumpreis speichern', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Grundriss hochladen' })).toBeDisabled();
  await name.locator('xpath=ancestor::form').evaluate((form) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await page.locator('[data-view="welcome"]').click();
  await expect(page.locator('#welcomeHeading')).toHaveCount(0);
  await expect(page.locator('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  fixture.releaseLocationSave();
  await expect(save).toBeEnabled(); await expect(name).toHaveValue('Keep the conflicting edit');
  await expect(page.locator('#toast')).toContainText('zwischenzeitlich geändert');
  expect(fixture.locationWrites).toHaveLength(1);
  await save.click(); await expect.poll(() => fixture.locationWrites.length).toBe(2);
  await expect(save).toBeEnabled();
  expect(fixture.locationWrites.map((write) => write.body.expectedRevision)).toEqual([1, 1]);
  await page.locator('[data-view="welcome"]').click();
  await expect(page.locator('dialog[aria-labelledby="managerUnsavedTitle"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(name).toHaveValue('Keep the conflicting edit');
});

test('CO-306 room upload preserves unrelated room and price drafts through its pending attachment write', async ({ page }) => {
  const fixture = await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'], holdLocationSave: true });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration', exact: true }).click();
  const name = page.locator('#manager-room-name-0');
  const price = page.locator('#manager-room-price-amount-0');
  await name.fill('Unsubmitted room name'); await price.fill('17.50');
  await page.locator('#manager-room-floorplan-upload-0').setInputFiles({ name: 'floorplan.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAD91JpzAAAAFElEQVR42mP4z8DAwMDAxAADCBYAOx0BA8VudC8AAAAASUVORK5CYII=', 'base64') });
  await page.getByRole('button', { name: 'Grundriss hochladen' }).click();
  await expect.poll(() => fixture.locationWrites.length).toBe(1);
  await expect(name).toBeDisabled(); await expect(price).toBeDisabled();
  expect(fixture.locationWrites[0].body.configuration.rooms[0].name).toBe('Room A');
  await page.locator('[data-view="welcome"]').click();
  await expect(page.locator('#welcomeHeading')).toHaveCount(0);
  fixture.releaseLocationSave();
  await expect(name).toBeEnabled(); await expect(name).toHaveValue('Unsubmitted room name');
  await expect(price).toHaveValue('17.50');
  await expect(page.locator('#manager-room-floorplan-0')).toHaveValue('11111111-1111-4111-8111-111111111111');
  expect(fixture.catalogueWrites).toHaveLength(0);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => fixture.locationWrites.length).toBe(2);
  await expect(name).toBeEnabled();
  expect(fixture.locationWrites[1].body).toMatchObject({ expectedRevision: 2,
    configuration: { rooms: [{ name: 'Unsubmitted room name', floorplanAssetId: '11111111-1111-4111-8111-111111111111' }] } });
  await expect(price).toHaveValue('17.50');
  expect(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
});

for (const status of [401, 403]) {
  test(`CO-306 authority loss ${status} clears Manager drafts and unload protection without a discard prompt`, async ({ page }) => {
    await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager'] });
    await page.route(`${ORIGIN}/api/v1/tenant/settings/locations`, async (route) => {
      if (route.request().method() !== 'PUT') { await route.fallback(); return; }
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({
        error: { code: status === 401 ? 'AUTHENTICATION_REQUIRED' : 'FORBIDDEN', requestId: API_REQUEST_ID },
      }) });
    });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="manager"]').click();
    await page.getByRole('tab', { name: 'Administration', exact: true }).click();
    await page.locator('#manager-room-name-0').fill('Revoked draft');
    await page.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(page.locator('[data-authority-invalid]')).toBeVisible();
    await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
    await expect(page.locator('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    expect(await page.evaluate(() => document.body.textContent.includes('Revoked draft'))).toBe(false);
  });
}


test('CO-306 staying in a dirty Manager editor restores the URL after a history/hash navigation', async ({ page }) => {
  await installProductionApplicationFixture(page, { roles: ['employee', 'conference_manager', 'tenant_admin'] });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-view="manager"]').click();
  await page.getByRole('tab', { name: 'Administration', exact: true }).click();
  const name = page.locator('#manager-room-name-0');
  await name.fill('Keep this route draft');
  const originalUrl = page.url();
  await page.evaluate(() => { location.hash = '#tenant-admin/locations'; });
  const dialog = page.locator('dialog[aria-labelledby="managerUnsavedTitle"]');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Hier bleiben', exact: true }).click();
  await expect(page).toHaveURL(originalUrl);
  await expect(name).toHaveValue('Keep this route draft');
  await expect(page.locator('[data-view="manager"]')).toHaveAttribute('aria-current', 'page');
  await page.evaluate(() => { location.hash = '#tenant-admin/locations'; });
  await dialog.getByRole('button', { name: 'Änderungen verwerfen', exact: true }).click();
  await expect(page.locator('[data-tenant-admin-shell]')).toBeVisible();
  await expect(page).toHaveURL(/#tenant-admin\/locations$/);
  await expect(page.locator('[data-manager-business-settings-root]')).toHaveCount(0);
});

for (const language of ['de', 'en']) {
  test(`CO-322 ${language}: overlong room checks focus the end date and recover at 24 hours or overnight`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('conference_language_v1', value), language);
    const fixture = await installProductionApplicationFixture(page, { timeZone: 'UTC' });
    await page.goto(`${ORIGIN}/`);
    await page.locator('[data-view="employee"]').click();
    await fillEmployeeSchedule(page, { start: '09:00', end: '09:01', internal: '12' });
    await page.locator('#productionMultiDay').check();
    const endDate = page.locator('#productionEndDate');
    await endDate.fill(futureDate(15));
    const next = page.getByRole('button', { name: language === 'de' ? 'Weiter' : 'Next', exact: true });
    const back = page.getByRole('button', { name: language === 'de' ? 'Zurück' : 'Back', exact: true });
    const check = page.getByRole('button', { name: language === 'de' ? 'Raumverfügbarkeit prüfen' : 'Check room availability', exact: true });
    await next.click();
    await page.getByRole('radio', { name: /Room A/ }).check();
    await check.focus();
    await check.press('Enter');

    await expect(page.locator('[data-step-panel="1"]')).toBeVisible();
    await expect(endDate).toBeFocused();
    await expect(endDate).toHaveAttribute('aria-invalid', 'true');
    await expect(endDate).toHaveAttribute('aria-describedby', /productionEmployeeStatus/);
    const status = page.locator('#productionEmployeeStatus');
    await expect(status).toContainText(language === 'de' ? 'höchstens 24 Stunden' : 'no more than 24 hours');
    await expect(page.locator('#productionTitle')).toHaveValue('Customer workshop');
    await expect(page.locator('#productionStart')).toHaveValue('09:00');
    await expect(page.locator('#productionEnd')).toHaveValue('09:01');
    await expect(endDate).toHaveValue(futureDate(15));
    await status.getByRole('link').focus();
    await status.getByRole('link').press('Enter');
    await expect(endDate).toBeFocused();
    expect(fixture.availabilityChecks).toHaveLength(0);
    expect(fixture.writes).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await next.click();
    await expect(endDate).toBeFocused();
    await expect(page.locator('[data-step-panel="1"]')).toBeVisible();
    expect(fixture.availabilityChecks).toHaveLength(0);

    await page.locator('#productionMultiDay').uncheck();
    await expect(endDate).not.toBeVisible();
    await expect(endDate).toHaveValue(futureDate());
    await expect(endDate).not.toHaveAttribute('aria-invalid');
    await expect(endDate).not.toHaveAttribute('aria-describedby', /productionEmployeeStatus/);
    await expect(status.getByRole('link')).toHaveCount(0);
    await next.click();
    await expect(next).toBeDisabled();
    await check.click();
    await expect(next).toBeEnabled();
    expect(fixture.availabilityChecks).toHaveLength(1);
    expect(fixture.availabilityChecks[0].body).toEqual({
      roomId: 'room-a', startsAt: `${futureDate()}T09:00:00.000Z`, endsAt: `${futureDate()}T09:01:00.000Z`,
    });

    await back.click();
    await page.locator('#productionMultiDay').check();
    await endDate.fill(futureDate(15));
    await next.click();
    await expect(endDate).toBeFocused();
    await expect(endDate).toHaveAttribute('aria-invalid', 'true');
    expect(fixture.availabilityChecks).toHaveLength(1);
    await page.locator('#productionEnd').fill('09:00');
    await expect(endDate).not.toHaveAttribute('aria-invalid');
    await expect(endDate).not.toHaveAttribute('aria-describedby', /productionEmployeeStatus/);
    await next.click();
    await expect(next).toBeDisabled();
    await check.click();
    await expect(next).toBeEnabled();
    expect(fixture.availabilityChecks).toHaveLength(2);
    expect(fixture.availabilityChecks[1].body).toEqual({
      roomId: 'room-a', startsAt: `${futureDate()}T09:00:00.000Z`, endsAt: `${futureDate(15)}T09:00:00.000Z`,
    });
    await next.click();
    await expect(page.locator('[data-step-panel="3"]')).toBeVisible();

    await back.click();
    await back.click();
    await page.locator('#productionStart').fill('22:00');
    await page.locator('#productionEnd').fill('06:00');
    await next.click();
    await expect(next).toBeDisabled();
    await check.click();
    await expect(next).toBeEnabled();
    expect(fixture.availabilityChecks).toHaveLength(3);
    expect(fixture.availabilityChecks[2].body).toEqual({
      roomId: 'room-a', startsAt: `${futureDate()}T22:00:00.000Z`, endsAt: `${futureDate(15)}T06:00:00.000Z`,
    });
    expect(fixture.writes).toHaveLength(0);
  });
}

for (const roles of [['employee'], ['employee', 'conference_manager']]) {
  test(`CO-68 ready ${roles.at(-1)} retains explicit logout without business calls or a login loop`, async ({ page }) => {
    test.slow();
    const session = sessionPayload(roles);
    session.tenant.status = 'ready';
    await installProductionApplicationFixture(page, { session });
    const calls = [];
    let signedOut = false;
    await page.route('**/api/**', async route => {
      const request = route.request();
      calls.push([request.method(), new URL(request.url()).pathname]);
      if (new URL(request.url()).pathname !== '/api/v1/session') return route.fallback();
      if (request.method() === 'DELETE') {
        expect(request.headers()['x-csrf-token']).toBe(CSRF_TOKEN);
        signedOut = true;
        return route.fulfill({ status: 204 });
      }
      if (signedOut) return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', requestId: API_REQUEST_ID } } });
      return route.fallback();
    });
    await page.goto(ORIGIN + '/');
    await expect(page.getByRole('heading', { name: 'Organisation noch nicht aktiviert' })).toBeVisible();
    await expect(page.getByText(/Sie sind angemeldet/)).toBeVisible();
    await expect(page.locator('#primaryNavigation button, .authentication-entry')).toHaveCount(0);
    expect(calls).toEqual([['GET', '/api/v1/session']]);
    const logout = page.getByRole('button', { name: 'Abmelden', exact: true });
    await logout.focus();
    await expect(logout).toBeFocused();
    const recheck = page.waitForResponse(response => response.url() === ORIGIN + '/api/v1/session'
      && response.request().method() === 'GET' && response.status() === 401);
    await logout.press('Enter');
    await recheck;
    await expect(page.locator('.authentication-entry button').first()).toBeVisible();
    expect(calls.slice(1, 3)).toEqual([['DELETE', '/api/v1/session'], ['GET', '/api/v1/session']]);
    expect(calls.filter(([method]) => method === 'DELETE')).toHaveLength(1);
  });
}
