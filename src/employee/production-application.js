import { formatMoney, formatNumber, locale, t } from '../core/i18n.js';
import { loadOpenBookingChanges } from '../shared/booking-change-loader.js';
import { canProposeProductionBookingChange } from '../shared/production-booking-change.js';
import { openProductionBookingChangeDialog } from '../shared/production-booking-change-editor.js';
import {
  loadCoherentRequestRoomContext,
  loadMissingRequestRoomContexts,
  productionRequestRoomTimeZone,
} from '../shared/request-room-context-loader.js';
import { button, clear, el, field, openDialog, showToast } from '../core/ui.js';
import {
  formatProductionDateTime,
  isProductionTimeZone,
  productionUtcInstant,
} from '../core/production-time.js';
import {
  repeatRequestProjection,
} from './server-request-projection.js';
import {
  initialServerRequestCalendarMonth,
  projectServerRequestCalendar,
  renderServerRequestCalendar,
} from './server-request-calendar.js';
import { renderServerRequestHistory } from './server-request-history.js';
import {
  composeServerRequestDraft,
  isSupportedRequestDuration,
  REQUEST_MAX_DURATION_HOURS,
} from '../shared/production-request-draft.js';
import { requestTextResult } from '../shared/request-text.js';
import { createServerRequestWorkflow } from './server-request-workflow.js';
import {
  cateringEditorOptions,
  equipmentEditorOptions,
  normalizeAllocationEditorDraft,
  normalizeCateringEditorDraft,
  roomEditorOptions,
  roomEquipmentNames,
  roomSupportsParticipants,
  serviceEditorOptions,
} from './server-request-editor.js';
import {
  buildServerRequestReview,
  roomAssetPreviewState,
} from './server-request-review.js';
import {
  renderProductionRequestBusinessDetails,
  renderProductionRequestSummary,
} from '../shared/production-request-details.js';
import {
  closeDetachedPrintWindow,
  closeDetachedPrintWindows,
  initializeDetachedPrintDocument,
  waitForDetachedPrintDocument,
  detachedPrintStylesReady,
  openDetachedPrintWindow,
} from '../shared/detached-print-window.js';
import { authorityFailureCode } from '../shared/authority-failure.js';
import { createAuthoritySurfaceRegistry } from '../shared/authority-surface-registry.js';
import { managedRoomMedia } from './room-media.js';
import { createCatalogueMediaApi } from '../core/catalogue-media-api.js';
import { createApiClient } from '../core/api-client.js';
import { RUNTIME_MODE, runtimeModeFromDocument } from '../core/security-policy.js';

const CANCELLABLE_STATUSES = new Set(['Submitted', 'In Review', 'Change Requested', 'Confirmed']);
const MAX_PARTICIPANTS = 500;

function safeParticipantCount(value) {
  if (String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_PARTICIPANTS ? parsed : null;
}

function errorMessage(error) {
  const causeCode = authorityFailureCode(error) || error?.cause?.code;
  if (causeCode === 'HTTP_401') return t('production.error.session');
  if (causeCode === 'HTTP_403') return t('production.error.forbidden');
  if (causeCode === 'HTTP_409') return t('production.error.conflict');
  return t('production.error.generic');
}

function roomLabel(room) {
  const capacity = Number.isSafeInteger(Number(room.capacity)) ? Number(room.capacity) : null;
  return capacity ? `${room.name} · ${capacity}` : String(room.name || room.id || '');
}

function roomPreviewVisual(path, label, className = '') {
  const image = el('img', {
    className: `room-asset-visual${className ? ` ${className}` : ''}`,
    attrs: { src: path, alt: label, loading: 'lazy', referrerpolicy: 'no-referrer' },
  });
  const status = el('p', { className: 'muted room-asset-note',
    text: t('production.employee.roomAssetLoading') });
  image.addEventListener('load', () => { status.textContent = ''; }, { once: true });
  image.addEventListener('error', () => {
    image.hidden = true;
    status.textContent = t('production.employee.roomAssetLoadError');
  }, { once: true });
  return el('div', { className: 'room-asset-frame' }, [image, status]);
}

function openRoomPreview(room, trigger, previewIndex, catalogueMedia) {
  const assets = roomAssetPreviewState(room);
  const managed = managedRoomMedia(room, catalogueMedia);
  const content = el('section', { className: 'room-asset-dialog' });
  if (room.description) {
    content.appendChild(el('p', { text: room.description }));
  }
  if (managed.floorplan) {
    content.appendChild(el('article', { className: 'room-asset-panel' }, [
      el('h3', { text: t('production.employee.roomFloorplanHeading') }),
      roomPreviewVisual(managed.floorplan, t('production.employee.roomFloorplanAlt', { room: room.name }), 'floorplan'),
    ]));
  }
  if (managed.media.length > 0) {
    const media = el('section', { className: 'room-asset-panel' }, [
      el('h3', { text: t('production.employee.roomMediaHeading') }),
    ]);
    const grid = el('div', { className: 'room-media-grid' });
    for (let index = 0; index < managed.media.length; index += 1) {
      grid.appendChild(roomPreviewVisual(managed.media[index], t('production.employee.roomMediaAlt', {
        room: room.name,
        index: formatNumber(index + 1),
        count: formatNumber(managed.media.length),
      }), 'media'));
    }
    media.appendChild(grid);
    content.appendChild(media);
  }
  if (!managed.floorplan && managed.media.length === 0) {
    content.appendChild(el('p', {
      className: 'info-box room-asset-empty',
      text: assets.hasFloorplan || assets.mediaCount
        ? t('production.employee.roomAssetLoadError') : t('production.employee.roomAssetsEmpty'),
    }));
  }
  content.appendChild(el('p', {
    className: 'muted room-asset-note',
    text: t('production.employee.roomAssetsPrivacy'),
  }));
  const close = button(t('common.close'));
  const dialog = openDialog({
    title: t('production.employee.roomPreviewTitle', { room: room.name }),
    content,
    actions: [close],
    labelledById: `productionRoomPreviewTitle-${previewIndex}`,
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (trigger.isConnected && document.documentElement.dataset.sessionLocked !== 'true') {
      trigger.focus();
    }
  }, { once: true });
  return dialog;
}

function openEmployeeCancellationConfirmation(request, confirmAction) {
  const dismiss = button(t('production.employee.keepRequest'));
  const confirm = button(t('requests.cancel'), { className: 'danger' });
  const requestTitle = request.details?.title
    || t('production.common.requestId', { id: request.id });
  const dialog = openDialog({
    title: t('production.employee.cancelTitle'),
    description: t('production.employee.cancelDescription', { title: requestTitle }),
    actions: [dismiss, confirm],
    labelledById: 'productionEmployeeCancelTitle',
  });
  let pending = false;
  dismiss.addEventListener('click', () => dialog.close());
  confirm.addEventListener('click', async () => {
    if (pending || !dialog.isConnected
      || document.documentElement.dataset.sessionLocked === 'true') return;
    pending = true;
    dismiss.disabled = true;
    confirm.disabled = true;
    dialog.close();
    await confirmAction();
  });
  return dialog;
}

function compositionDraft(request, catalog, overrides = {}) {
  return composeServerRequestDraft({
    request,
    catalog,
    overrides,
    defaultTitle: t('production.employee.title'),
  });
}

function requestCard(request, catalog, currentRoomContext, openChange, {
  detailState,
  mutationInFlight = () => false,
  onCancel, onCancelConfirmation, onChange, onGuestInfo, onHistory, onPrint, onRepeat, onResubmit,
}) {
  const room = catalog.rooms.find((entry) => entry.id === request.roomId)
    || (currentRoomContext?.room?.id === request.roomId ? currentRoomContext.room : null);
  const timeZone = productionRequestRoomTimeZone(room, catalog, currentRoomContext);
  const article = el('article', {
    className: 'request-card request-card-compact',
    dataset: { productionRequestId: request.id },
    attrs: { tabindex: '-1' },
  }, [
    el('header', { className: 'request-card-summary' }, [
      el('h3', { text: request.details?.title || t('production.common.requestId', { id: request.id }) }),
      renderProductionRequestSummary(request, { roomLabel: room ? roomLabel(room) : request.roomId, timeZone }),
    ]),
  ]);
  const businessDetails = renderProductionRequestBusinessDetails(request, {
    expanded: detailState.has(request.id),
    onToggle: (open) => { if (open) detailState.add(request.id); else detailState.delete(request.id); },
  });
  if (businessDetails) article.appendChild(businessDetails);
  if (request.statusReason) article.appendChild(el('p', { text: request.statusReason }));
  const mutationControls = [];
  let interactionPending = false;
  const updateMutationControls = () => {
    const disabled = interactionPending || mutationInFlight();
    mutationControls.forEach((control) => { control.disabled = disabled; });
  };
  const registerMutationControl = (control) => {
    mutationControls.push(control);
    updateMutationControls();
    return control;
  };
  const runMutation = async (operation) => {
    if (interactionPending || mutationInFlight()) return;
    interactionPending = true;
    updateMutationControls();
    try {
      await operation();
    } finally {
      interactionPending = false;
      if (article.isConnected) updateMutationControls();
    }
  };
  if (openChange === undefined && request.status === 'Confirmed') {
    article.appendChild(el('p', {
      className: 'error-box',
      text: t('production.bookingChange.unavailable'),
    }));
  } else {
    if (openChange) {
      article.appendChild(el('p', {
        className: 'info-box',
        text: t(`production.bookingChange.status.${openChange.status}`),
      }));
    }
    if (canProposeProductionBookingChange(request.status, openChange)) {
      const change = registerMutationControl(button(t('production.bookingChange.propose')));
      change.addEventListener('click', () => { void runMutation(() => onChange(request)); });
      article.appendChild(change);
    }
  }
  if (CANCELLABLE_STATUSES.has(request.status)) {
    const cancel = registerMutationControl(button(t('requests.cancel'), { className: 'danger' }));
    cancel.addEventListener('click', () => {
      onCancelConfirmation(
        request,
        () => runMutation(() => onCancel(request.id)),
      );
    });
    article.appendChild(cancel);
  }
  const history = button(t('production.manager.historyTab'));
  history.addEventListener('click', () => onHistory(request, history));
  const secondaryActions = [history];
  if (request.status === 'Confirmed') {
    const guest = registerMutationControl(button(t('guest.title')));
    guest.addEventListener('click', () => {
      void runMutation(() => onGuestInfo(request, currentRoomContext, guest));
    });
    const print = registerMutationControl(button(t('guest.print')));
    print.addEventListener('click', () => {
      void runMutation(() => onPrint(request, currentRoomContext));
    });
    secondaryActions.push(guest, print);
  }
  if (['Rejected', 'Cancelled'].includes(request.status)) {
    const repeat = button(t(request.status === 'Rejected' ? 'requests.repeatRejected' : 'requests.repeat'));
    repeat.addEventListener('click', () => onRepeat(request));
    secondaryActions.push(repeat);
  }
  article.appendChild(el('div', { className: 'button-row' }, secondaryActions));
  if (request.status === 'Change Requested') {
    const resubmit = button(t('requests.editChange'), { className: 'primary' });
    resubmit.addEventListener('click', () => onResubmit(request));
    article.appendChild(resubmit);
  }
  return article;
}

export function createProductionEmployeeApplication({
  appRoot,
  setPageHeading,
  persistence,
  onNavigate = null,
  draftStore = null,
  onAuthorityFailure = null,
} = {}) {
  if (!appRoot || typeof setPageHeading !== 'function') throw new TypeError('PRODUCTION_EMPLOYEE_UI_REQUIRED');
  if (onAuthorityFailure !== null && typeof onAuthorityFailure !== 'function') {
    throw new TypeError('PRODUCTION_EMPLOYEE_AUTHORITY_HANDLER_REQUIRED');
  }
  if (
    !persistence
    || typeof persistence.loadCatalog !== 'function'
    || typeof persistence.checkRoomAvailability !== 'function'
    || typeof persistence.loadBookingChange !== 'function'
    || typeof persistence.loadRequestRoomContext !== 'function'
    || typeof persistence.proposeBookingChange !== 'function'
    || typeof persistence.startRequestWorkflow !== 'function'
    || typeof persistence.abandonRequestWorkflow !== 'function'
  ) {
    throw new TypeError('PRODUCTION_PERSISTENCE_REQUIRED');
  }

  let catalog = Object.freeze({ rooms: Object.freeze([]) });
  let demoMedia = new Map();
  const demoRuntime = runtimeModeFromDocument(document) === RUNTIME_MODE.DEMO;

  async function loadDemoMedia() {
    if (!demoRuntime) {
      const assets = await createCatalogueMediaApi({ apiClient: createApiClient() }).list();
      return new Map(assets.map((entry) => [`${entry.ownerKind}:${entry.ownerId}`, entry]));
    }
    const response = await createApiClient().request('v1/demo/media');
    if (!Array.isArray(response?.assets) || response.assets.length > 40) return new Map();
    return new Map(response.assets.filter((entry) =>
      ['catering_package', 'catering_item'].includes(entry?.ownerKind)
      && typeof entry.ownerId === 'string'
      && /^\/api\/v1\/demo\/media\/[0-9a-f-]{36}$/i.test(entry.url)
      && typeof entry.altText === 'string'
    ).map((entry) => [`${entry.ownerKind}:${entry.ownerId}`, entry]));
  }

  function cateringVisual(kind, id) {
    const media = demoMedia.get(`${kind}:${id}`);
    return media ? roomPreviewVisual(media.url, media.altText, 'catering-asset-visual') : null;
  }
  let queuedRequest = null;
  let queuedResubmission = false;
  let submissionNotice = null;
  let editorRenderGeneration = 0;
  let activeRequestsRefresh = null;
  const requestMutations = new Map();
  const authoritySurfaces = createAuthoritySurfaceRegistry();

  function reserveRequestMutation(requestId, kind) {
    if (requestMutations.has(requestId)) return null;
    const tracked = {
      kind, notified: false, reconciled: false, promise: null,
    };
    requestMutations.set(requestId, tracked);
    return tracked;
  }

  function beginRequestMutation(requestId, kind, operation) {
    const tracked = reserveRequestMutation(requestId, kind);
    if (!tracked) return null;
    tracked.promise = Promise.resolve().then(operation);
    return tracked;
  }

  function queueRequest(request, { resubmit = false } = {}) {
    if (resubmit || Date.parse(request.startsAt) > Date.now()) {
      queuedRequest = request;
    } else {
      const room = catalog.rooms.find((entry) => entry.id === request.roomId);
      const timeZone = productionRequestRoomTimeZone(room, catalog);
      queuedRequest = isProductionTimeZone(timeZone)
        ? repeatRequestProjection(request, Date.now(), timeZone)
        : Object.freeze({ ...request, roomId: '', startsAt: '', endsAt: '' });
    }
    queuedResubmission = resubmit;
    if (typeof onNavigate === 'function') onNavigate('employee');
    else void renderRequest();
  }

  function guestPresentationDetails(guest, currentRoomContext) {
    const siteValues = currentRoomContext?.guestPublicValues;
    const roomValues = currentRoomContext?.room?.guestPublicValues;
    const features = [...new Set([
      ...(siteValues?.accessibilityFeatures || []),
      ...(roomValues?.accessibilityFeatures || []),
    ])];
    return [
      [t('room.floor'), roomValues?.floorNumber === null || roomValues?.floorNumber === undefined
        ? '' : formatNumber(roomValues.floorNumber)],
      [t('manager.publicTransport'), siteValues
        ? t(`guest.publicAvailability.${siteValues.publicTransport}`) : ''],
      [t('guest.arrival'), siteValues ? t(`guest.publicArrival.${siteValues.arrival}`) : ''],
      [t('manager.parking'), siteValues
        ? t(`guest.publicAvailability.${siteValues.parking}`) : ''],
      [t('manager.accessibility'), features.map((feature) => t(`guest.publicFeature.${feature}`)).join(', ')],
      [t('manager.contact'), guest?.contact
        ? [guest.contact.name, guest.contact.email, guest.contact.phone].filter(Boolean).join(' · ')
        : ''],
      [t('guest.wifi'), guest ? t(`guest.wifiPolicy.${guest?.wifiPolicy || 'not_available'}`) : ''],
    ].map(([term, value]) => [term, value || t('guest.notPublished')]);
  }

  async function printRequest(
    request,
    currentRoomContext = null,
    printWindow = openDetachedPrintWindow(),
  ) {
    if (!printWindow) {
      showToast(t('guest.popupBlocked'));
      return false;
    }
    let doc;
    try {
      await waitForDetachedPrintDocument(printWindow);
      doc = initializeDetachedPrintDocument(printWindow, {
        lang: locale().split('-')[0],
        title: t('requests.pdf'),
      });
    } catch {
      const reportFailure = !printWindow.closed;
      closeDetachedPrintWindow(printWindow);
      if (reportFailure) showToast(t('guest.printUnavailable'));
      return false;
    }
    const room = catalog.rooms.find((entry) => entry.id === request.roomId)
      || (currentRoomContext?.room?.id === request.roomId ? currentRoomContext.room : null);
    const site = catalog.sites?.find((entry) => entry.id === room?.siteId)
      || (currentRoomContext?.site?.id === room?.siteId ? currentRoomContext.site : null);
    const guest = currentRoomContext?.guestPresentation;
    const address = guest?.address;
    const formattedAddress = address
      ? [address.line1, address.line2, `${address.postalCode} ${address.city}`, address.countryCode]
        .filter(Boolean).join(', ')
      : t('guest.askOrganizer');
    const node = (tag, text = '', className = '') => {
      const element = doc.createElement(tag);
      element.textContent = text;
      element.className = className;
      return element;
    };
    const hero = node('header', '', 'guest-print-hero');
    const heading = node('h1', t('guest.welcome', {
      title: request.details?.title || t('guest.title'),
    }));
    hero.append(node('small', t('app.title')), heading, node('p', t('guest.subtitle')));
    const content = node('main', '', 'guest-print-content');
    const details = guestPresentationDetails(guest, currentRoomContext);
    const list = (rows) => {
      const result = node('dl');
      rows.forEach(([term, value]) => result.append(node('dt', term), node('dd', value)));
      return result;
    };
    const card = (title, rows, className = '') => {
      const section = node('section', '', `guest-print-card ${className}`);
      section.append(node('h2', title), list(rows));
      return section;
    };
    const facts = node('section', '', 'guest-print-facts');
    [
      [t('production.employee.start'), formattedRequestValue(request.startsAt, room, catalog, currentRoomContext)],
      [t('production.employee.end'), formattedRequestValue(request.endsAt, room, catalog, currentRoomContext)],
      [t('production.employee.room'), room ? roomLabel(room) : t('guest.askOrganizer')],
      [t('schedule.location'), site?.name || t('guest.askOrganizer')],
    ].forEach((row) => {
      const fact = node('article', '', 'guest-print-card');
      fact.append(list([row]));
      facts.append(fact);
    });
    const grid = node('div', '', 'guest-print-grid');
    const directions = card(t('guest.address'), [
      [t('guest.address'), formattedAddress], details[1], details[2], details[3],
    ]);
    grid.append(directions, card(t('guest.contact'), [details[0], details[4], details[5]]));
    content.append(facts, grid, card(t('guest.wifi'), [details[6]], 'guest-print-wifi'));
    const route = guest?.routeUrl ? doc.createElement('a') : null;
    if (route) {
      route.href = guest.routeUrl;
      route.target = '_blank';
      route.rel = 'noopener noreferrer';
      route.textContent = t('guest.route');
      directions.append(route);
    }
    const print = doc.createElement('button');
    print.type = 'button';
    print.className = 'print-action';
    print.textContent = t('guest.print');
    print.disabled = true;
    print.addEventListener('click', () => printWindow.print());
    doc.body.append(print, hero, content);
    detachedPrintStylesReady(printWindow).then(() => {
      if (!printWindow.closed && doc.body.contains(print)) print.disabled = false;
    }).catch(() => {
      closeDetachedPrintWindow(printWindow);
      showToast(t('guest.printUnavailable'));
    });
    printWindow.focus();
    return true;
  }

  function openGuestInfo(request, currentRoomContext, onPrint) {
    const room = catalog.rooms.find((entry) => entry.id === request.roomId)
      || (currentRoomContext?.room?.id === request.roomId ? currentRoomContext.room : null);
    const guest = currentRoomContext?.guestPresentation;
    const address = guest?.address;
    const formattedAddress = address
      ? [address.line1, address.line2, `${address.postalCode} ${address.city}`, address.countryCode]
        .filter(Boolean).join(', ')
      : t('guest.askOrganizer');
    const close = button(t('common.close'));
    const print = button(t('guest.print'), { className: 'primary' });
    const site = currentRoomContext?.site;
    const details = guestPresentationDetails(guest, currentRoomContext);
    const list = (rows) => el('dl', { className: 'details-list' }, rows.flatMap(([term, value]) => [
      el('dt', { text: term }), el('dd', { text: value }),
    ]));
    const section = (title, rows) => el('section', { className: 'guest-information-section' }, [
      el('h3', { text: title }), list(rows),
    ]);
    const directions = section(t('guest.address'), [
      [t('schedule.location'), site?.name || t('guest.notPublished')],
      [t('guest.address'), formattedAddress], details[0], details[1], details[3],
    ]);
    if (guest?.routeUrl) directions.append(el('a', {
      href: guest.routeUrl, target: '_blank', rel: 'noopener noreferrer', text: t('guest.route'),
    }));
    const content = el('section', { className: 'guest-information' }, [
      el('p', { className: 'status-pill', text: t('status.Confirmed') }),
      list([
        [t('production.employee.start'), formattedRequestValue(request.startsAt, room, catalog, currentRoomContext)],
        [t('production.employee.end'), formattedRequestValue(request.endsAt, room, catalog, currentRoomContext)],
        [t('production.employee.room'), room?.name || t('guest.notPublished')],
      ]),
      el('div', { className: 'guest-information-grid' }, [
        directions, section(t('guest.onSite'), [details[2], details[4], details[6]]),
      ]),
      section(t('manager.contact'), [details[5]]),
    ]);
    const dialog = openDialog({
      title: t('guest.welcome', { title: request.details?.title || t('guest.title') }),
      description: t('guest.subtitle'), content, actions: [close, print],
      labelledById: `guestInformation-${request.id}`,
    });
    close.addEventListener('click', () => dialog.close());
    print.addEventListener('click', async () => {
      if (print.disabled) return;
      print.disabled = true;
      try { await onPrint(() => dialog.close()); }
      finally { if (print.isConnected) print.disabled = false; }
    });
    authoritySurfaces.track(dialog);
    return dialog;
  }

  function localizedGuest(value) {
    return value || '';
  }

  function formattedRequestValue(value, room, requestCatalog, currentRoomContext = null) {
    return formatProductionDateTime(value, {
      locale: locale(),
      timeZone: productionRequestRoomTimeZone(room, requestCatalog, currentRoomContext),
    }) || t('production.common.timeUnavailable');
  }

  function wallValues(timestamp, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(Date.parse(timestamp));
    const values = Object.fromEntries(parts.filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value]));
    return Object.freeze({ date: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` });
  }

  async function renderRequest() {
    const generation = ++editorRenderGeneration;
    activeRequestsRefresh = null;
    clear(appRoot);
    setPageHeading(t('production.employee.title'), t('production.employee.subtitle'));
    const root = el('form', { className: 'card', attrs: { novalidate: 'novalidate' } }, [
      el('p', { className: 'muted', text: t('production.common.loading') }),
    ]);
    root.addEventListener('submit', (event) => event.preventDefault());
    appRoot.appendChild(root);
    let authorityProjectionInvalid = false;
    const isCurrentEditor = () => (
      generation === editorRenderGeneration
      && root.parentNode === appRoot
      && document.documentElement.dataset.sessionLocked !== 'true'
      && !authorityProjectionInvalid
    );
    const invalidateEditorAuthority = (error) => {
      authorityProjectionInvalid = true;
      editorRenderGeneration += 1;
      activeRequestsRefresh = null;
      requestMutations.clear();
      closeDetachedPrintWindows();
      authoritySurfaces.closeAll();
      if (onAuthorityFailure?.(error)) return true;
      if (!root.isConnected) return false;
      clear(root);
      root.removeAttribute('aria-busy');
      const status = el('p', {
        className: 'error-box',
        text: errorMessage(error),
        attrs: { tabindex: '-1', role: 'status' },
      });
      root.appendChild(status);
      requestAnimationFrame(() => {
        if (authorityProjectionInvalid && root.isConnected) status.focus();
      });
      return true;
    };
    let requestCatalog;
    try {
      requestCatalog = await persistence.loadCatalog();
      if (!isCurrentEditor()) return;
      catalog = requestCatalog;
      demoMedia = await loadDemoMedia().catch((error) => {
        if (authorityFailureCode(error)) throw error;
        return new Map();
      });
      if (!isCurrentEditor()) return;
    } catch (error) {
      if (authorityFailureCode(error)) {
        invalidateEditorAuthority(error);
        return;
      }
      if (!isCurrentEditor()) return;
      clear(root);
      root.appendChild(el('p', { className: 'error-box', text: t('production.employee.loadError') }));
      return;
    }
    clear(root);
    let sourceRequest = queuedRequest;
    const isResubmission = queuedResubmission;
    let resubmissionVersionCurrent = true;
    queuedRequest = null;
    queuedResubmission = false;
    const restoredDraft = sourceRequest ? null : draftStore?.load?.() || null;
    const requestWorkflow = isResubmission ? null : createServerRequestWorkflow({
      persistence, draftStore: sourceRequest ? null : draftStore,
    });
    let workflowMutationPending = false;
    const rooms = roomEditorOptions(requestCatalog);
    if (!rooms.length) {
      root.appendChild(el('p', { className: 'info-box', text: t('production.employee.noRooms') }));
      return;
    }

    const room = el('input', { id: 'productionRoom', attrs: { type: 'hidden' } });
    const sourceRoom = rooms.find((entry) => entry.id === sourceRequest?.roomId);
    const restoredRoom = rooms.find((entry) => entry.id === restoredDraft?.roomId);
    const sourceTimeZone = productionRequestRoomTimeZone(sourceRoom, requestCatalog);
    const sourceStart = sourceRequest && isProductionTimeZone(sourceTimeZone)
      ? wallValues(sourceRequest.startsAt, sourceTimeZone) : null;
    const sourceEnd = sourceRequest && isProductionTimeZone(sourceTimeZone)
      ? wallValues(sourceRequest.endsAt, sourceTimeZone) : null;
    if (sourceRoom) room.value = sourceRoom.id;
    else if (restoredRoom) room.value = restoredRoom.id;
    const date = el('input', { attrs: { type: 'date', value: sourceStart?.date || restoredDraft?.startDate || '' } });
    const endDate = el('input', { attrs: { type: 'date', value: sourceEnd?.date || restoredDraft?.endDate || sourceStart?.date || '' } });
    const multiDay = el('input', { type: 'checkbox', checked: Boolean(date.value && endDate.value && date.value !== endDate.value) });
    const start = el('input', { attrs: { type: 'time', value: sourceStart?.time || restoredDraft?.startTime || '' } });
    const end = el('input', { attrs: { type: 'time', value: sourceEnd?.time || restoredDraft?.endTime || '' } });
    const internal = el('input', { attrs: { type: 'number', min: '0', max: String(MAX_PARTICIPANTS), value: String(sourceRequest?.internalParticipants ?? restoredDraft?.internalParticipants ?? 1) } });
    const external = el('input', { attrs: { type: 'number', min: '0', max: String(MAX_PARTICIPANTS), value: String(sourceRequest?.externalParticipants ?? restoredDraft?.externalParticipants ?? 0) } });
    const title = el('input', { attrs: { type: 'text', maxlength: '160', value: sourceRequest?.details?.title || restoredDraft?.title || '' } });
    const specialRequirements = el('textarea', { attrs: { maxlength: '2000' }, value: sourceRequest?.details?.specialRequirements || restoredDraft?.specialRequirements || '' });
    const dietaryRequirements = el('textarea', { attrs: { maxlength: '2000' }, value: sourceRequest?.details?.dietaryRequirements || restoredDraft?.dietaryRequirements || '' });
    [title, date, endDate, start, end, internal, external].forEach((control) => {
      control.required = true;
      control.setAttribute('aria-required', 'true');
    });
    const selectedServices = new Set(sourceRequest?.details?.serviceIds || restoredDraft?.serviceIds || []);
    const selectedEquipment = new Set(sourceRequest?.details?.equipmentIds || restoredDraft?.equipmentIds || []);
    let packageSelection = sourceRequest?.details?.catering?.packageSelection
      ? { ...sourceRequest.details.catering.packageSelection }
      : (restoredDraft?.packageSelection ? { ...restoredDraft.packageSelection } : null);
    const itemQuantities = Object.fromEntries(
      sourceRequest?.details?.catering?.itemQuantities
        ? sourceRequest.details.catering.itemQuantities.map((entry) => [entry.itemId, entry.quantity])
        : Object.entries(restoredDraft?.itemQuantities || {}),
    );
    const initialCateringParticipants = sourceRequest?.details?.catering?.participantCount
      ?? restoredDraft?.cateringParticipants ?? null;
    let defaultCateringParticipants = initialCateringParticipants === null;
    const cateringParticipants = el('input', {
      attrs: {
        type: 'number', min: '0', max: String(MAX_PARTICIPANTS), step: '1',
        value: String(initialCateringParticipants ?? 0),
      },
    });
    const servicePanel = el('fieldset', { className: 'room-option-fieldset selection-option-fieldset' });
    const equipmentPanel = el('fieldset', { className: 'room-option-fieldset selection-option-fieldset' });
    const renderSelections = (panel, entries, selected, heading) => {
      clear(panel);
      panel.appendChild(el('legend', { className: 'selection-group-legend', text: heading }));
      if (!room.value) {
        panel.appendChild(el('p', { className: 'muted', text: t('schedule.locationPlaceholder') }));
        return;
      }
      const applicableIds = new Set(entries.map((entry) => entry.id));
      [...selected].forEach((id) => { if (!applicableIds.has(id)) selected.delete(id); });
      if (!entries.length) {
        panel.appendChild(el('p', { className: 'muted', text: t('production.employee.noSelections') }));
        return;
      }
      const grid = el('div', { className: 'selection-grid' });
      entries.forEach((entry) => {
        const control = el('input', { attrs: { type: 'checkbox', value: entry.id } });
        control.checked = selected.has(entry.id);
        const card = el('label', { className: `option-card selection-option-card${control.checked ? ' selected' : ''}` }, [
          control,
          el('span', { className: 'selection-option-content' }, [
            el('strong', { className: 'selection-option-name', text: entry.name }),
            entry.description
              ? el('span', { className: 'selection-option-description', text: entry.description })
              : null,
            el('strong', {
              className: 'price',
              dataset: { uxPriceBasis: 'request' },
              text: `${formatMoney(entry.price.amountMinor / 100, entry.price.currency)} · ${t('price.perRequest')}`,
            }),
          ]),
        ]);
        control.addEventListener('change', () => {
          if (control.checked) selected.add(entry.id); else selected.delete(entry.id);
          card.classList.toggle('selected', control.checked);
        });
        grid.appendChild(card);
      });
      panel.appendChild(grid);
    };
    const renderServiceControls = () => {
      renderSelections(servicePanel, serviceEditorOptions(requestCatalog, room.value), selectedServices, t('review.services'));
      renderSelections(equipmentPanel, equipmentEditorOptions(requestCatalog, room.value), selectedEquipment, t('production.employee.equipmentHeading'));
    };
    const roomSearch = el('input', { type: 'search', attrs: { maxlength: '160' } });
    const suitableOnly = el('input', { type: 'checkbox' });
    const roomCount = el('p', { attrs: { role: 'status', 'aria-live': 'polite' } });
    const selectedRoomSummary = el('p', { className: 'info-box' });
    const resetRoomFilters = button(t('manager.ux.resetFilters'));
    const roomSelectionGrid = el('div', { className: 'selection-grid' });
    const filterRooms = () => {
      const query = roomSearch.value.trim().toLocaleLowerCase(locale());
      let shown = 0;
      for (const card of roomSelectionGrid.children) {
        const entry = rooms.find((candidate) => candidate.id === card.dataset.roomId);
        const selected = room.value === entry.id;
        card.hidden = !selected && (!entry.name.toLocaleLowerCase(locale()).includes(query)
          || (suitableOnly.checked && card.querySelector('input').disabled));
        if (!card.hidden) shown += 1;
      }
      roomCount.textContent = t('managerSettings.catalogue.searchCount', { shown: formatNumber(shown), total: formatNumber(rooms.length) });
      const selected = rooms.find((entry) => entry.id === room.value);
      selectedRoomSummary.hidden = !selected;
      selectedRoomSummary.textContent = selected ? t('production.employee.roomSelected', { name: selected.name }) : '';
    };
    roomSearch.addEventListener('input', filterRooms);
    suitableOnly.addEventListener('change', filterRooms);
    resetRoomFilters.addEventListener('click', () => {
      roomSearch.value = ''; suitableOnly.checked = false; filterRooms(); roomSearch.focus();
    });
    const roomSelectionPanel = el('fieldset', { className: 'room-option-fieldset' }, [
      el('legend', { className: 'sr-only', text: t('production.employee.roomOptions') }),
      roomSelectionGrid,
    ]);
    // Room metadata is fixed for this editor. Rebuilding private no-store images
    // on every keystroke can exhaust the authenticated request budget in WebKit.
    const updateRoomCards = rooms.map((entry, index) => {
      const assets = roomAssetPreviewState(entry);
      const capacityStatusDescriptionId = `productionRoomCapacityStatus-${index}`;
      const capacityDescriptionId = `productionRoomCapacity-${index}`;
      const roomStateDescriptionId = `productionRoomState-${index}`;
      const roomNameId = `productionRoomName-${index}`;
      const control = el('input', {
        id: `productionRoomOption-${index}`,
        attrs: {
          type: 'radio',
          name: 'productionRoomChoice',
          value: entry.id,
          required: 'required',
          'aria-labelledby': roomNameId,
        },
      });
      control.addEventListener('change', () => {
        if (!control.checked) return;
        room.value = entry.id;
        room.dispatchEvent(new Event('input', { bubbles: true }));
        room.dispatchEvent(new Event('change', { bubbles: true }));
        if (isCurrentEditor()) control.focus();
      });
      const badge = el('span', { id: capacityStatusDescriptionId });
      const capacity = el('p', { id: capacityDescriptionId });
      const state = el('p', { id: roomStateDescriptionId });
      const card = el('article', { dataset: { roomId: entry.id } }, [
        control,
        badge,
        el('h3', { id: roomNameId }, [
          el('label', { attrs: { for: control.id }, text: entry.name }),
        ]),
        capacity,
      ]);
      if (entry.price) {
        card.appendChild(el('strong', {
          className: 'price',
          text: `${formatMoney(
            Number(entry.price.amountMinor || 0) / 100,
            entry.price.currency,
          )} · ${t('room.cost')}`,
        }));
      }
      const managed = managedRoomMedia(entry, demoMedia);
      if (managed.floorplan || managed.media.length > 0) {
        card.append(
          roomPreviewVisual(
            managed.floorplan || managed.media[0],
            t('production.employee.roomAssetsAvailable', {
              room: entry.name,
              count: formatNumber(managed.media.length),
            }),
            'room-floorplan-preview',
          ),
          el('p', {
            className: 'muted room-asset-summary',
            text: t('production.employee.roomAssetsSummary', {
              floorplan: managed.floorplan
                ? t('production.employee.roomAssetAvailable')
                : t('production.employee.roomAssetUnavailable'),
              count: formatNumber(managed.media.length),
            }),
          }),
        );
      } else {
        card.appendChild(el('p', {
          className: 'muted room-asset-empty',
          text: assets.hasFloorplan || assets.mediaCount
            ? t('production.employee.roomAssetLoadError') : t('production.employee.roomAssetsEmpty'),
        }));
      }
      const preview = button(t('production.employee.roomPreviewAction'), {
        className: 'secondary room-preview-action',
        attrs: { 'aria-haspopup': 'dialog' },
      });
      preview.addEventListener('click', () => {
        authoritySurfaces.track(openRoomPreview(entry, preview, index, demoMedia));
      });
      card.appendChild(preview);
      if (entry.equipment.length) {
        card.appendChild(el('p', {
          className: 'room-equipment',
          text: t('production.employee.roomEquipment', { equipment: roomEquipmentNames(entry,catalog)
            .map(name=>name ?? t('production.employee.roomEquipmentUnavailable')).join(', ') }),
        }));
      }
      roomSelectionGrid.appendChild(card);
      return (participants, currentKey) => {
        const supported = roomSupportsParticipants(
          entry,
          participants,
          requestCatalog.bookingPolicy?.rules?.maximumParticipants,
        );
        const selected = room.value === entry.id;
        card.className = `option-card${selected ? ' selected' : ''}${supported ? '' : ' disabled'}`;
        control.checked = selected;
        control.disabled = !supported;
        control.setAttribute('aria-describedby', [
          capacityStatusDescriptionId, capacityDescriptionId, ...(selected ? [roomStateDescriptionId] : []),
        ].join(' '));
        badge.className = `badge ${supported ? 'success' : 'danger'}`;
        badge.textContent = supported
          ? t('production.employee.roomCapacitySuitable')
          : t('production.employee.roomCapacityInsufficient');
        capacity.textContent = t('room.capacity', { capacity: entry.capacity, needed: participants });
        if (!selected) {
          state.remove();
          return;
        }
        const roomAvailabilityState = availabilityStateKey !== null
          && currentKey === availabilityStateKey ? availabilityState : 'unchecked';
        const availabilityMessageKey = {
          available: 'production.employee.roomStateAvailable',
          checking: 'production.employee.roomStateChecking',
          occupied: 'production.employee.roomStateOccupied',
          error: 'production.employee.roomStateError',
          unchecked: 'production.employee.roomStateUnchecked',
        }[roomAvailabilityState];
        state.className = roomAvailabilityState === 'available'
          ? 'validation-ok'
          : (['occupied', 'error'].includes(roomAvailabilityState) ? 'validation-bad' : 'muted');
        state.dataset.roomAvailabilityState = roomAvailabilityState;
        state.textContent = t(availabilityMessageKey);
        if (!state.parentNode) capacity.after(state);
      };
    });
    const renderRoomControls = () => {
      const participants = (safeParticipantCount(internal.value) || 0)
        + (safeParticipantCount(external.value) || 0);
      const selectedRoom = rooms.find((entry) => entry.id === room.value);
      if (selectedRoom && !roomSupportsParticipants(
        selectedRoom,
        participants,
        requestCatalog.bookingPolicy?.rules?.maximumParticipants,
      )) room.value = '';
      const currentKey = availabilityKey(currentAvailabilityWindow());
      updateRoomCards.forEach((update) => update(participants, currentKey));
      filterRooms();
    };
    let roomSelectionWasCleared = false;
    const refreshRoomsForParticipants = () => {
      const previousRoomId = room.value;
      renderRoomControls();
      if (previousRoomId && !room.value) {
        roomSelectionWasCleared = true;
        renderServiceControls();
        renderCateringControls();
      }
    };
    internal.addEventListener('input', refreshRoomsForParticipants);
    external.addEventListener('input', refreshRoomsForParticipants);
    const cateringPanel = el('section', { attrs: { 'aria-label': t('catering.heading') } });
    const renderCateringControls = () => {
      const previouslyExpanded = cateringPanel.querySelector('[data-catering-options]')?.open;
      clear(cateringPanel);
      if (!room.value) {
        cateringPanel.append(
          el('h2', { text: t('catering.heading'), attrs: { tabindex: '-1' } }),
          el('p', { className: 'muted', text: t('schedule.locationPlaceholder') }),
        );
        return;
      }
      const options = cateringEditorOptions(requestCatalog, room.value);
      const applicableItemIds = new Set(options.items.map((entry) => entry.id));
      Object.keys(itemQuantities).forEach((itemId) => {
        if (!applicableItemIds.has(itemId)) delete itemQuantities[itemId];
      });
      const packageOptions = options.packages.flatMap((entry) => (
        [...(entry.variants || [])].filter((variant) => variant.active !== false)
          .sort((left, right) => (left.order - right.order) || left.id.localeCompare(right.id))
          .map((variant) => ({ package: entry, variant }))
      ));
      if (!packageOptions.some((entry) => entry.package.id === packageSelection?.packageId
        && entry.variant.id === packageSelection?.variantId)) packageSelection = null;
      const packageFieldset = el('fieldset', { className: 'catering-option-fieldset' }, [
        el('legend', { className: 'selection-group-legend', text: t('production.employee.cateringPackages') }),
      ]);
      const packageGrid = el('div', { className: 'catering-package-grid' });
      const packageControls = [];
      const syncPackageCards = () => {
        packageControls.forEach(({ control, card }) => card.classList.toggle('selected', control.checked));
      };
      const noPackage = el('input', {
        id: 'productionCateringPackage-none',
        attrs: {
          type: 'radio', name: 'productionCateringPackage', value: '',
          'aria-label': t('catering.noPackage'),
        },
        checked: packageSelection === null,
      });
      const noPackageCard = el('label', {
        className: `option-card catering-variant-card${noPackage.checked ? ' selected' : ''}`,
      }, [
        noPackage,
        el('span', { className: 'catering-card-title', text: t('catering.noPackage') }),
        el('span', {
          className: 'muted catering-card-copy',
          text: t('production.employee.cateringNoPackageDescription'),
        }),
      ]);
      packageControls.push({ control: noPackage, card: noPackageCard });
      noPackage.addEventListener('change', () => {
        if (noPackage.checked) packageSelection = null;
        syncPackageCards();
      });
      packageGrid.appendChild(noPackageCard);
      packageOptions.forEach(({ package: packageEntry, variant }, index) => {
        const selected = packageEntry.id === packageSelection?.packageId
          && variant.id === packageSelection?.variantId;
        const control = el('input', {
          id: `productionCateringPackage-${index}`,
          attrs: {
            type: 'radio', name: 'productionCateringPackage', value: String(index),
            'aria-label': `${packageEntry.name} · ${variant.name}`,
          },
          checked: selected,
        });
        const includedItems = packageEntry.itemIds.map((itemId) => (
          options.items.find((item) => item.id === itemId)?.name
        )).filter(Boolean);
        const card = el('label', {
          className: `option-card catering-variant-card${selected ? ' selected' : ''}`,
        }, [
          control,
          cateringVisual('catering_package', packageEntry.id),
          el('span', {
            className: 'catering-card-title',
            text: `${packageEntry.name} · ${variant.name}`,
          }),
          packageEntry.description
            ? el('span', {
              className: 'catering-package-description catering-card-copy',
              text: packageEntry.description,
            })
            : null,
          variant.description
            ? el('span', { className: 'muted catering-card-copy', text: variant.description })
            : null,
          includedItems.length
            ? el('span', {
              className: 'catering-included-items catering-card-copy',
              text: t('production.employee.cateringIncludedItems', {
                items: includedItems.join(' · '),
              }),
            })
            : null,
          el('strong', {
            className: 'price',
            text: t('production.employee.cateringPricePerPerson', {
              price: formatMoney(variant.price.amountMinor / 100, variant.price.currency),
            }),
          }),
        ]);
        packageControls.push({ control, card });
        control.addEventListener('change', () => {
          if (control.checked) {
            packageSelection = { packageId: packageEntry.id, variantId: variant.id };
          }
          syncPackageCards();
        });
        packageGrid.appendChild(card);
      });
      packageFieldset.appendChild(packageGrid);
      if (!packageOptions.length) {
        packageFieldset.appendChild(el('p', {
          className: 'muted',
          text: t('production.employee.cateringPackagesEmpty'),
        }));
      }
      const itemFieldset = el('fieldset', { className: 'catering-option-fieldset' }, [
        el('legend', { className: 'selection-group-legend', text: t('catering.items') }),
      ]);
      const itemGrid = el('div', { className: 'catering-item-grid' });
      const offers = el('details', { dataset: { cateringOptions: 'true' } }, [
        el('summary', { text: t('production.employee.cateringOptions') }),
        el('p', { className: 'muted', text: t('production.employee.cateringOptionsHint') }),
        packageFieldset, itemFieldset,
      ]);
      offers.open = previouslyExpanded ?? Boolean(packageSelection || Object.values(itemQuantities).some((value) => Number(value) > 0));
      cateringPanel.append(
        el('h2', { text: t('catering.heading'), attrs: { tabindex: '-1' } }),
        el('p', { className: 'muted', text: t('catering.desc') }),
        field({
          id: 'productionCateringParticipants', label: t('catering.people'), control: cateringParticipants,
          hint: t('catering.peopleHint'),
        }),
        offers,
      );
      if (!options.items.length) {
        itemFieldset.appendChild(el('p', { className: 'muted', text: t('catering.noItems') }));
      }
      options.items.forEach((item, index) => {
        const quantity = el('input', {
          attrs: { type: 'number', min: '0', max: '1000', step: '1', value: String(itemQuantities[item.id] || 0) },
        });
        const card = el('article', {
          className: `option-card catering-item-card${Number(quantity.value) > 0 ? ' selected' : ''}`,
        }, [
          cateringVisual('catering_item', item.id),
          el('h3', { text: item.name }),
          item.description ? el('p', { className: 'muted', text: item.description }) : null,
          el('strong', {
            className: 'price',
            text: t('production.employee.cateringPricePerItem', {
              price: formatMoney(item.price.amountMinor / 100, item.price.currency),
            }),
          }),
          field({
            id: `productionCateringItem-${index}`,
            label: t('production.employee.cateringQuantity', { item: item.name }),
            control: quantity,
          }),
        ]);
        quantity.addEventListener('input', () => {
          itemQuantities[item.id] = quantity.value;
          card.classList.toggle('selected', Number(quantity.value) > 0);
        });
        itemGrid.appendChild(card);
      });
      itemFieldset.appendChild(itemGrid);
    };

    const activeCostCenterIds = new Set(requestCatalog.costCenters
      .filter((entry) => entry.active !== false).map((entry) => entry.id));
    const allocationRows = sourceRequest?.allocations?.entries
      ? sourceRequest.allocations.entries.map((entry) => ({
        costCenterId: entry.costCenterId,
        percentage: (entry.percentageBasisPoints / 100).toFixed(2).replace(/\.00$/, ''),
      }))
      : (restoredDraft?.allocations || [])
        .filter((entry) => activeCostCenterIds.has(entry.costCenterId))
        .map((entry) => ({ ...entry }));
    if (!sourceRequest && !restoredDraft && !allocationRows.length
      && requestCatalog.costAllocation?.allocationRequired && requestCatalog.costCenters.length) {
      allocationRows.push({ costCenterId: requestCatalog.costCenters[0].id, percentage: '100' });
    }
    const allocationPanel = el('section', { attrs: { 'aria-label': t('cost.allocations') } });
    let scheduleDraftSave = () => {};
    let markDraftEdited = () => {};
    const renderAllocationControls = () => {
      clear(allocationPanel);
      allocationPanel.append(
        el('h3', { text: t('cost.allocations') }),
        el('p', { className: 'muted', text: t(requestCatalog.costAllocation?.allocationRequired
          ? 'cost.allocRequiredHint' : 'cost.allocOptionalHint') }),
      );
      const allocationStatus = el('p', {
        attrs: { role: 'status', 'aria-live': 'polite' },
      });
      const updateAllocationStatus = () => {
        const sum = allocationRows.reduce((total, entry) => total + Number(entry.percentage || 0), 0);
        allocationStatus.className = Math.abs(sum - 100) < 0.001
          || (!allocationRows.length && !requestCatalog.costAllocation?.allocationRequired)
          ? 'validation-ok' : 'validation-bad';
        allocationStatus.textContent = t('cost.sum', {
          sum: formatNumber(sum, { maximumFractionDigits: 2 }),
        });
      };
      allocationRows.forEach((allocation, index) => {
        const row = el('article', { className: 'allocation-row' });
        const center = el('select', { attrs: { required: true } });
        center.appendChild(el('option', { value: '', text: t('cost.costCenter') }));
        requestCatalog.costCenters.filter((entry) => entry.active !== false).forEach((entry) => {
          center.appendChild(el('option', { value: entry.id, text: `${entry.code} · ${entry.name}` }));
        });
        center.value = allocation.costCenterId;
        center.addEventListener('change', () => { allocation.costCenterId = center.value; });
        const percentage = el('input', {
          attrs: { type: 'number', min: '0.01', max: '100', step: '0.01', value: allocation.percentage },
        });
        percentage.addEventListener('input', () => {
          allocation.percentage = percentage.value;
          updateAllocationStatus();
        });
        const remove = button(t('common.delete'));
        remove.addEventListener('click', () => {
          allocationRows.splice(index, 1);
          markDraftEdited();
          renderAllocationControls();
        });
        row.append(
          field({ id: `productionAllocationCenter-${index}`, label: t('cost.costCenter'), control: center, required: true }),
          field({ id: `productionAllocationPercent-${index}`, label: t('cost.percent'), control: percentage, required: true }),
          remove,
        );
        allocationPanel.appendChild(row);
      });
      allocationPanel.appendChild(allocationStatus);
      updateAllocationStatus();
      const add = button(t('cost.add'));
      add.disabled = allocationRows.length >= Math.min(100, requestCatalog.costCenters.length);
      add.addEventListener('click', () => {
        const used = new Set(allocationRows.map((entry) => entry.costCenterId));
        const next = requestCatalog.costCenters.find((entry) => entry.active !== false && !used.has(entry.id));
        if (next) {
          allocationRows.push({ costCenterId: next.id, percentage: '0' });
          markDraftEdited();
        }
        renderAllocationControls();
      });
      allocationPanel.appendChild(add);
    };
    renderCateringControls();
    renderServiceControls();
    renderAllocationControls();
    const status = el('p', {
      id: 'productionEmployeeStatus',
      className: 'muted',
      attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    const scheduleControls = [title, date, start, endDate, end, internal, external];
    const textFields = [
      { control: title, label: 'schedule.title', maximum: 160, step: 1 },
      { control: specialRequirements, label: 'schedule.special', maximum: 2_000, step: 1, nullable: true, multiline: true },
      { control: dietaryRequirements, label: 'catering.dietary', maximum: 2_000, step: 4, nullable: true, multiline: true },
    ];
    const clearControlValidation = (control) => {
      control.removeAttribute('aria-invalid');
      if (status.dataset.invalidControlId === control.id) {
        status.textContent = '';
        status.className = 'muted';
        delete status.dataset.invalidControlId;
      }
      const describedBy = (control.getAttribute('aria-describedby') || '')
        .split(' ').filter((id) => id && id !== status.id).join(' ');
      if (describedBy) control.setAttribute('aria-describedby', describedBy);
      else control.removeAttribute('aria-describedby');
    };
    const showControlValidation = (control, message = t('production.employee.validation')) => {
      for (let parent = control.parentElement; parent && parent !== root; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      if (control === endDate) { multiDay.checked = true; endDateField.hidden = false; }
      control.setAttribute('aria-invalid', 'true');
      const describedBy = new Set((control.getAttribute('aria-describedby') || '').split(' ').filter(Boolean));
      describedBy.add(status.id);
      control.setAttribute('aria-describedby', [...describedBy].join(' '));
      status.className = 'error-box';
      if (!control.id) control.id = 'productionInvalidControl';
      status.dataset.invalidControlId = control.id;
      const link = el('a', { attrs: { href: `#${control.id}` }, text: message });
      link.addEventListener('click', (event) => { event.preventDefault(); control.focus(); });
      status.replaceChildren(link);
      control.focus();
      return false;
    };
    const validateTextField = (entry) => {
      const result = requestTextResult(entry.control.value, entry);
      if (!result.error) return true;
      const messageKey = result.error === 'required' ? 'production.employee.textRequired'
        : result.error === 'length' ? 'production.employee.textLength'
          : entry.multiline ? 'production.employee.textMultilineCharacters' : 'production.employee.textCharacters';
      return showControlValidation(entry.control, t(messageKey, {
        field: t(entry.label), maximum: formatNumber(entry.maximum),
      }));
    };
    [...scheduleControls, specialRequirements, dietaryRequirements].forEach((control) => {
      control.addEventListener('input', () => clearControlValidation(control));
    });
    [date, start, endDate, end].forEach((control) => {
      control.addEventListener('input', () => clearControlValidation(endDate));
    });
    for (const panel of [cateringPanel, allocationPanel]) {
      for (const eventName of ['input', 'change']) panel.addEventListener(eventName, event => {
        if (event.target.matches('input, select')) clearControlValidation(event.target);
      });
    }
    cateringParticipants.addEventListener('input', () => {
      defaultCateringParticipants = false;
      clearControlValidation(cateringParticipants);
    });
    const checkAvailability = button(t('production.employee.checkAvailability'));
    const submit = button(t(isResubmission ? 'review.resubmit' : 'production.employee.submit'), { className: 'primary', disabled: true });
    let submissionFailed = false;
    const recheckRoom = button(t('production.employee.recheckRoom'));
    recheckRoom.addEventListener('click', () => moveToStep(2));
    const inspectRequests = button(t('production.employee.inspectRequests'));
    for (const control of [inspectRequests, recheckRoom]) {
      control.setAttribute('aria-describedby', 'productionSubmissionRecovery');
    }
    inspectRequests.addEventListener('click', async () => {
      if (!isCurrentEditor() || workflowMutationPending) return;
      // Repeated requests own an in-memory workflow and deliberately do not
      // overwrite the ordinary draft store. Inspect without disposing that editor.
      if (sourceRequest) {
        const content = el('section', { attrs: { 'aria-live': 'polite', 'aria-busy': 'true' } }, [
          el('p', { className: 'muted', text: t('production.common.loading') }),
        ]);
        const close = button(t('common.close'));
        const dialog = openDialog({
          title: t('production.employee.requestsTitle'),
          content,
          actions: [close],
          labelledById: 'productionRepeatedRequestOutcomes',
        });
        authoritySurfaces.track(dialog);
        close.addEventListener('click', () => dialog.close());
        const isCurrentInspection = () => isCurrentEditor() && dialog.open && dialog.isConnected;
        try {
          const requests = await persistence.listOwnRequests();
          if (!isCurrentInspection()) return;
          clear(content);
          if (!requests.length) content.appendChild(el('p', {
            className: 'info-box', text: t('requests.none'),
          }));
          for (const request of requests) {
            content.appendChild(el('article', { className: 'request-card' }, [
              el('h3', { text: request.details?.title || t('production.common.requestId', { id: request.id }) }),
              el('p', { text: t('production.common.requestId', { id: request.id }) }),
              el('dl', { className: 'details-list' }, [
                el('dt', { text: t('production.common.status') }),
                el('dd', { text: t(`status.${request.status}`) }),
              ]),
            ]));
          }
        } catch (error) {
          if (!isCurrentEditor()) return;
          if (authorityFailureCode(error)) invalidateEditorAuthority(error);
          else if (isCurrentInspection()) {
            clear(content);
            content.appendChild(el('p', { className: 'error-box', text: errorMessage(error) }));
          }
        } finally {
          if (isCurrentInspection()) content.removeAttribute('aria-busy');
        }
        return;
      }
      scheduleDraftSave({ immediate: true });
      onNavigate?.('requests');
    });
    let verifiedAvailabilityKey = null;
    let availabilityState = 'unchecked';
    let availabilityStateKey = null;
    let availabilityGeneration = 0;

    const currentAvailabilityWindow = () => {
      const selectedRoom = rooms.find((entry) => entry.id === room.value);
      const internalParticipants = safeParticipantCount(internal.value);
      const externalParticipants = safeParticipantCount(external.value);
      const totalParticipants = internalParticipants === null || externalParticipants === null
        ? null : internalParticipants + externalParticipants;
      const timeZone = productionRequestRoomTimeZone(selectedRoom, requestCatalog);
      const startsAt = productionUtcInstant(date.value, start.value, timeZone);
      const endsAt = productionUtcInstant(endDate.value, end.value, timeZone);
      if (!roomSupportsParticipants(
        selectedRoom,
        totalParticipants,
        requestCatalog.bookingPolicy?.rules?.maximumParticipants,
      )
        || !startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) return null;
      return Object.freeze({ roomId: selectedRoom.id, startsAt, endsAt });
    };
    const availabilityKey = (window) => window
      ? `${window.roomId}|${window.startsAt}|${window.endsAt}`
      : null;
    const isAvailabilityVerified = (window = currentAvailabilityWindow()) => {
      const key = availabilityKey(window);
      return verifiedAvailabilityKey !== null && key !== null && key === verifiedAvailabilityKey;
    };
    const invalidateAvailability = () => {
      availabilityGeneration += 1;
      verifiedAvailabilityKey = null;
      availabilityState = 'unchecked';
      availabilityStateKey = availabilityKey(currentAvailabilityWindow());
      checkAvailability.disabled = false;
      submit.disabled = true;
      status.className = 'muted';
      status.textContent = t(roomSelectionWasCleared
        ? 'production.employee.roomSelectionCleared'
        : 'production.employee.availabilityRequired');
      roomSelectionWasCleared = false;
      roomSelectionPanel.removeAttribute('aria-invalid');
      roomSelectionPanel.removeAttribute('aria-describedby');
      renderRoomControls();
      if (actions?.isConnected) renderActiveStep();
    };
    date.addEventListener('input', () => {
      if (!multiDay.checked || !endDate.value) endDate.value = date.value;
    });
    multiDay.addEventListener('change', () => {
      clearControlValidation(endDate);
      endDateField.hidden = !multiDay.checked;
      if (!multiDay.checked) endDate.value = date.value;
      endDate.dispatchEvent(new Event('input', { bubbles: true }));
    });
    [room, date, endDate, start, end, internal, external]
      .forEach((control) => control.addEventListener('input', invalidateAvailability));
    room.addEventListener('change', () => {
      renderServiceControls();
      renderCateringControls();
    });

    const stepLabels = [
      'request.step.schedule',
      'request.step.room',
      'request.step.services',
      'request.step.catering',
      'request.step.costs',
      'request.step.review',
    ];
    const participantTotal = el('section', {
      className: 'participant-total',
      attrs: { 'aria-live': 'polite' },
    });
    const updateParticipantTotal = () => {
      const count = (safeParticipantCount(internal.value) || 0)
        + (safeParticipantCount(external.value) || 0);
      if (defaultCateringParticipants) cateringParticipants.value = String(count);
      clear(participantTotal);
      participantTotal.append(
        el('span', { text: t('schedule.total') }),
        el('strong', { text: String(count) }),
        el('small', { text: t('schedule.totalHint') }),
      );
    };
    internal.addEventListener('input', updateParticipantTotal);
    external.addEventListener('input', updateParticipantTotal);
    updateParticipantTotal();

    const endDateField = field({ id: 'productionEndDate', label: t('production.employee.endDate'), control: endDate, required: true });
    endDateField.hidden = !multiDay.checked;
    const scheduleGrid = el('div', { className: 'request-schedule-groups' }, [
      field({ id: 'productionTitle', label: t('schedule.title'), control: title, required: true }),
      el('fieldset', { className: 'request-schedule-group' }, [
        el('legend', { text: t('production.employee.scheduleTime') }),
        el('div', { className: 'form-grid two' }, [
          field({ id: 'productionDate', label: t('schedule.date'), control: date, required: true }),
          field({ id: 'productionStart', label: t('production.employee.start'), control: start, required: true }),
          field({ id: 'productionEnd', label: t('production.employee.end'), control: end, required: true }),
          field({ id: 'productionMultiDay', label: t('production.employee.multiDay'), control: multiDay }),
          endDateField,
        ]),
      ]),
      el('fieldset', { className: 'request-schedule-group' }, [
        el('legend', { text: t('production.employee.scheduleParticipants') }),
        el('div', { className: 'form-grid two' }, [
          field({ id: 'productionInternal', label: t('production.employee.internal'), control: internal, required: true }),
          field({ id: 'productionExternal', label: t('production.employee.external'), control: external, required: true }),
          participantTotal,
        ]),
      ]),
    ]);
    const optionalNotes = el('details', { dataset: { requestOptionalNotes: 'true' } }, [
      el('summary', { text: t('schedule.special') }),
      field({ id: 'productionSpecial', label: t('schedule.special'), control: specialRequirements,
        hint: t('schedule.specialHint'), optional: true }),
    ]);
    optionalNotes.open = Boolean(specialRequirements.value);
    const costPreview = el('section', { dataset: { costPreview: 'true' } });
    const panels = [
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '1' } }, [
        el('div', { className: 'section-heading' }, [
          el('div', {}, [el('h2', { text: t('schedule.heading'), attrs: { tabindex: '-1' } }), el('p', { text: t('schedule.desc') })]),
        ]),
        scheduleGrid,
        optionalNotes,
      ]),
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '2' } }, [
        el('div', { className: 'section-heading' }, [
          el('div', {}, [
            el('h2', {
              text: t('production.employee.roomOptionsHeading'),
              attrs: { tabindex: '-1' },
            }),
            el('p', { text: t('production.employee.roomOptionsDescription') }),
          ]),
        ]),
        room,
        el('div', { className: 'toolbar' }, [
          field({ id: 'productionRoomSearch', label: t('production.employee.roomSearch'), control: roomSearch }),
          field({ id: 'productionRoomSuitable', label: t('production.employee.roomSuitableOnly'), control: suitableOnly }),
          resetRoomFilters,
        ]), roomCount, selectedRoomSummary,
        roomSelectionPanel,
        el('aside', {
          className: 'info-box',
          attrs: { role: 'note' },
          text: t('production.employee.roomAvailabilityInstruction'),
        }),
      ]),
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '3' } }, [
        el('div', { className: 'section-heading' }, [
          el('div', {}, [el('h2', { text: t('services.heading'), attrs: { tabindex: '-1' } }), el('p', { text: t('services.desc') })]),
        ]),
        servicePanel,
        equipmentPanel,
      ]),
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '4' } }, [
        cateringPanel,
        field({ id: 'productionDietary', label: t('catering.dietary'), control: dietaryRequirements }),
      ]),
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '5' } }, [
        el('div', { className: 'section-heading' }, [
          el('div', {}, [el('h2', { text: t('cost.heading'), attrs: { tabindex: '-1' } }), el('p', { text: t('cost.desc') })]),
        ]),
        costPreview,
        allocationPanel,
      ]),
      el('section', { className: 'card wizard-card', dataset: { stepPanel: '6' } }),
    ];
    const stepper = el('nav', { className: 'stepper', attrs: { 'aria-label': t('a11y.steps') } });
    const stepperList = el('ol');
    const stepControls = stepLabels.map((key, index) => {
      const number = index + 1;
      const control = button(`${number}. ${t(key)}`, {
        className: 'step',
        attrs: { 'aria-label': t('a11y.step', { step: number, label: t(key) }) },
      });
      stepperList.appendChild(el('li', {}, [control]));
      return control;
    });
    stepper.appendChild(stepperList);
    const mobileProgress = el('section', {
      className: 'ux-mobile-progress',
      dataset: { uxMobileProgress: 'true' },
      attrs: { role: 'group' },
    });
    const recoveryHint = el('p', {
      id: 'productionSubmissionRecovery',
      className: 'muted', text: t(isResubmission
        ? 'production.employee.resubmissionRecovery' : 'production.employee.submissionRecovery'),
    });
    recoveryHint.hidden = true;
    const actionStatus = el('div', {}, [
      status,
      recoveryHint,
      el('span', { id: 'draftStatus', className: 'draft-status', attrs: { role: 'status', 'aria-live': 'polite' } }),
    ]);
    const actions = el('footer', { className: 'wizard-actions request-action-bar' });
    const discardDraft = button(t('production.employee.discardDraft'), { className: 'secondary' });
    const draftActions = el('div', { className: 'request-draft-actions' }, isResubmission ? [] : [discardDraft]);
    draftActions.hidden = isResubmission;
    let activeStep = restoredDraft?.activeStep || 1;

    const currentReviewModel = () => buildServerRequestReview({
      catalog: requestCatalog,
      roomId: room.value,
      internalParticipants: internal.value,
      externalParticipants: external.value,
      serviceIds: [...selectedServices],
      equipmentIds: [...selectedEquipment],
      cateringParticipantCount: cateringParticipants.value,
      packageSelection,
      itemQuantities,
      allocations: allocationRows,
      dietaryRequirements: dietaryRequirements.value,
      specialRequirements: specialRequirements.value,
    });
    const reviewPriceRows = (price) => {
      const previewMoney = (amountMinor) => formatMoney(amountMinor / 100, price.currency);
      return price ? [
        [t('cost.room'), previewMoney(price.breakdown.roomMinor)],
        [t('review.services'), previewMoney(price.breakdown.servicesMinor)],
        [t('production.employee.equipmentHeading'), previewMoney(price.breakdown.equipmentMinor)],
        [t('catering.package'), previewMoney(price.breakdown.cateringPackageMinor)],
        [t('catering.items'), previewMoney(price.breakdown.cateringItemsMinor)],
        [t('review.total'), previewMoney(price.totalMinor)],
      ] : [[t('review.total'), t('production.employee.reviewPriceUnavailable')]];
    };
    const renderCostPreview = () => {
      clear(costPreview);
      costPreview.append(
        el('h3', { text: t('production.employee.reviewPriceBreakdown') }),
        el('dl', { className: 'details-list review-details' }, reviewPriceRows(currentReviewModel().price)
          .flatMap(([term, value]) => [el('dt', { text: term }), el('dd', { text: value })])),
        el('p', { className: 'muted review-price-note', text: t('cost.note') }),
      );
    };

    const renderReview = () => {
      const review = panels[5];
      clear(review);
      const selectedRoom = rooms.find((entry) => entry.id === room.value);
      const window = currentAvailabilityWindow();
      const timeZone = productionRequestRoomTimeZone(selectedRoom, requestCatalog);
      const schedule = window ? t('production.employee.reviewSchedule', {
        start: formatProductionDateTime(window.startsAt, { locale: locale(), timeZone }),
        end: formatProductionDateTime(window.endsAt, { locale: locale(), timeZone }),
      }) : '';
      const model = currentReviewModel();
      const none = t('common.none');
      const joinedNames = (entries) => entries.map((entry) => entry.name).join(' · ') || none;
      const cateringPackage = model.catering.packageSelection
        ? `${model.catering.packageSelection.package.name} · ${model.catering.packageSelection.variant.name}`
        : t('catering.noPackage');
      const cateringItems = model.catering.items.map((entry) => (
        `${entry.item.name} × ${formatNumber(entry.quantity)}${entry.includedByPackage
          ? ` · ${t('production.employee.cateringIncludedByPackage')}` : ''}`
      )).join(' · ') || t('catering.noItems');
      const includedItems = model.catering.packageSelection?.includedItems
        .map((entry) => entry.name).join(' · ') || none;
      const allocationText = model.allocations.map((entry) => (
        `${entry.costCenter.code} · ${entry.costCenter.name}: ${formatNumber(entry.percentage / 100, {
          style: 'percent', maximumFractionDigits: 2,
        })}`
      )).join(' · ') || none;
      const reviewGrid = el('div', { className: 'review-grid' });
      const reviewCard = (heading, rows, targetStep, section) => {
        const edit = button(t('review.edit'), { className: 'ux-review-edit' });
        edit.setAttribute('aria-label', t('review.editAria', { section: heading }));
        edit.addEventListener('click', () => moveToStep(targetStep));
        return el('article', {
          className: 'review-card',
          dataset: { reviewSection: section },
        }, [
          el('div', { className: 'ux-review-card-header' }, [el('h3', { text: heading }), edit]),
          el('dl', { className: 'details-list review-details' }, rows.flatMap(([term, value]) => [
            el('dt', { text: term }),
            el('dd', { className: 'request-detail-text', text: value || none }),
          ])),
        ]);
      };

      reviewGrid.append(
        reviewCard(t('production.employee.reviewEventParticipants'), [
          [t('schedule.title'), title.value.trim()],
          [t('review.schedule'), schedule],
          [t('production.employee.internal'), formatNumber(model.participants.internal)],
          [t('production.employee.external'), formatNumber(model.participants.external)],
          [t('schedule.total'), formatNumber(model.participants.total)],
          [t('review.special'), model.specialRequirements || none],
        ], 1, 'event'),
        reviewCard(t('review.room'), [
          [t('production.employee.room'), roomLabel(model.room || {})],
          [t('production.employee.roomFacilities'), joinedNames(
            roomEquipmentNames(model.room,catalog).map(name=>({
              name: name ?? t('production.employee.roomEquipmentUnavailable'),
            })),
          )],
        ], 2, 'room'),
        reviewCard(t('production.employee.reviewServicesEquipment'), [
          [t('review.services'), joinedNames(model.services)],
          [t('production.employee.equipmentHeading'), joinedNames(model.equipment)],
        ], 3, 'services-equipment'),
        reviewCard(t('review.catering'), [
          [t('catering.package'), cateringPackage],
          [t('catering.people'), formatNumber(model.catering.participantCount)],
          [t('production.employee.cateringIncludedItemsLabel'), includedItems],
          [t('catering.items'), cateringItems],
          [t('catering.dietary'), model.dietaryRequirements || t('catering.noDietary')],
        ], 4, 'catering'),
        reviewCard(t('review.costs'), [
          [t('cost.allocations'), allocationText],
        ], 5, 'allocations'),
        reviewCard(t('production.employee.reviewPriceBreakdown'), reviewPriceRows(model.price), 5, 'price'),
      );
      review.append(
        el('div', { className: 'section-heading' }, [
          el('div', {}, [el('h2', { text: t('review.heading'), attrs: { tabindex: '-1' } }), el('p', { text: t('review.desc') })]),
        ]),
        reviewGrid,
        el('p', { className: 'muted review-price-note', text: t('cost.note') }),
        el('aside', { className: 'tentative-box', attrs: { role: 'note' } }, [
          el('strong', { text: t('review.provisional') }),
          el('p', { text: t('review.provisionalText') }),
        ]),
      );
    };

    const renderActiveStep = () => {
      panels.forEach((panel, index) => { panel.hidden = index + 1 !== activeStep; });
      stepControls.forEach((control, index) => {
        const number = index + 1;
        control.className = `step${number === activeStep ? ' active' : ''}${number < activeStep ? ' done' : ''}`;
        control.disabled = number > activeStep;
        if (number === activeStep) control.setAttribute('aria-current', 'step');
        else control.removeAttribute('aria-current');
      });
      clear(mobileProgress);
      const progressLabel = t('a11y.step', { step: activeStep, label: t(stepLabels[activeStep - 1]) });
      mobileProgress.setAttribute('aria-label', progressLabel);
      mobileProgress.append(
        el('strong', { text: progressLabel }),
        el('span', { className: 'ux-progress-dots' }, stepLabels.map((_, index) => el('span', {
          className: `ux-progress-dot${index + 1 === activeStep ? ' active' : ''}${index + 1 < activeStep ? ' done' : ''}`,
        }))),
      );
      if (activeStep === 5) renderCostPreview();
      if (activeStep === 6) renderReview();
      recoveryHint.hidden = !submissionFailed || activeStep !== 6;
      clear(actions);
      if (activeStep > 1) {
        const back = button(t('common.back'));
        back.addEventListener('click', () => moveToStep(activeStep - 1));
        actions.appendChild(back);
      }
      actions.appendChild(el('span', { className: 'spacer' }));
      if (activeStep === 2) actions.appendChild(checkAvailability);
      if (activeStep < 6) {
        const next = button(t('common.next'), { className: 'primary' });
        next.disabled = activeStep === 2 && !isAvailabilityVerified();
        next.addEventListener('click', () => moveToStep(activeStep + 1));
        actions.appendChild(next);
      } else {
        if (submissionFailed) {
          if (!isResubmission) actions.appendChild(inspectRequests);
          actions.appendChild(recheckRoom);
        }
        actions.appendChild(submit);
      }
    };

    const focusStep = () => {
      if (!isCurrentEditor()) return;
      panels[activeStep - 1].querySelector('h2, input, select, textarea, button')?.focus();
    };
    const validateRequestDuration = (window) => {
      if (!window || isSupportedRequestDuration(window.startsAt, window.endsAt)) return true;
      if (activeStep !== 1) moveToStep(1);
      return showControlValidation(endDate, t('production.employee.durationLimit', {
        maximum: formatNumber(REQUEST_MAX_DURATION_HOURS),
      }));
    };
    const validateStep = (stepNumber) => {
      for (const entry of textFields.filter((item) => item.step === stepNumber)) {
        clearControlValidation(entry.control);
        if (!validateTextField(entry)) return false;
      }
      if (stepNumber === 1) {
        scheduleControls.forEach(clearControlValidation);
        const internalParticipants = safeParticipantCount(internal.value);
        const externalParticipants = safeParticipantCount(external.value);
        const participantCount = internalParticipants === null || externalParticipants === null
          ? null : internalParticipants + externalParticipants;
        const startsAtLocal = `${date.value}T${start.value}`;
        const endsAtLocal = `${endDate.value}T${end.value}`;
        const invalidTime = [date, start, endDate, end]
          .find((control) => !control.value || !control.checkValidity());
        if (invalidTime) return showControlValidation(invalidTime, t('production.employee.timeRequired'));
        if (internalParticipants === null || externalParticipants === null) {
          return showControlValidation(internalParticipants === null ? internal : external,
            t('production.employee.participantInteger', { maximum: formatNumber(MAX_PARTICIPANTS) }));
        }
        if (participantCount < 1 || participantCount > MAX_PARTICIPANTS) {
          return showControlValidation(internal, t('production.employee.participantTotal', { maximum: formatNumber(MAX_PARTICIPANTS) }));
        }
        if (endsAtLocal <= startsAtLocal) return showControlValidation(end, t('production.employee.endAfterStart'));
        if (!validateRequestDuration(currentAvailabilityWindow())) return false;
      }
      if (stepNumber === 2 && !isAvailabilityVerified()) {
        roomSelectionPanel.setAttribute('aria-invalid', 'true');
        roomSelectionPanel.setAttribute('aria-describedby', status.id);
        status.className = 'error-box';
        status.textContent = t('production.employee.availabilityRequired');
        checkAvailability.focus();
        return false;
      }
      if (stepNumber === 4) {
        clearControlValidation(cateringParticipants);
        try {
          normalizeCateringEditorDraft({
            participantCount: cateringParticipants.value,
            packageSelection,
            itemQuantities,
            totalParticipants: (safeParticipantCount(internal.value) || 0)
              + (safeParticipantCount(external.value) || 0),
            catalog: requestCatalog,
            roomId: room.value,
          });
        } catch {
          const quantity = [...cateringPanel.querySelectorAll('[id^="productionCateringItem-"]')]
            .find(control => !control.checkValidity());
          if (quantity) return showControlValidation(quantity, t('production.employee.cateringQuantityInvalid'));
          return showControlValidation(cateringParticipants, t('production.employee.cateringParticipantsInvalid', {
            maximum: formatNumber((safeParticipantCount(internal.value) || 0) + (safeParticipantCount(external.value) || 0)),
          }));
        }
      }
      if (stepNumber === 5) {
        allocationPanel.querySelectorAll('[aria-invalid="true"]').forEach(clearControlValidation);
        try {
          normalizeAllocationEditorDraft({ allocations: allocationRows, catalog: requestCatalog });
        } catch {
          const controls = [...allocationPanel.querySelectorAll('select, input')];
          const invalidControl = controls.find(control => !control.checkValidity());
          if (invalidControl) return showControlValidation(invalidControl,
            t(invalidControl.tagName === 'SELECT' ? 'production.employee.allocationCenterRequired' : 'production.employee.allocationPercentInvalid'));
          const seen = new Set();
          const duplicate = [...allocationPanel.querySelectorAll('select')].find(control => {
            if (seen.has(control.value)) return true;
            seen.add(control.value);
            return false;
          });
          if (duplicate) return showControlValidation(duplicate, t('production.employee.allocationDuplicate'));
          const target = allocationPanel.querySelector('input, button');
          return target ? showControlValidation(target, t(allocationRows.length
            ? 'production.employee.allocationTotalInvalid' : 'production.employee.allocationCenterRequired')) : false;
        }
      }
      return true;
    };
    function moveToStep(targetStep) {
      if (workflowMutationPending) return;
      if (targetStep > activeStep && !validateStep(activeStep)) return;
      activeStep = Math.max(1, Math.min(6, targetStep));
      status.className = 'muted';
      if (activeStep !== 2) status.textContent = '';
      renderActiveStep();
      focusStep();
      scheduleDraftSave({ immediate: true });
    }
    stepControls.forEach((control, index) => {
      control.addEventListener('click', () => moveToStep(index + 1));
    });
    root.append(mobileProgress, stepper, actionStatus, actions, ...panels, draftActions);
    renderRoomControls();
    renderActiveStep();
    invalidateAvailability();

    if (restoredDraft) showToast(t('draft.restored'));
    let draftTimer = null;
    let draftDirty = false;
    if (!sourceRequest && draftStore) {
      const saveDraft = () => {
        draftTimer = null;
        if (!draftDirty || !isCurrentEditor()) return;
        draftStore.save({
          roomId: room.value,
          startDate: date.value,
          endDate: endDate.value,
          startTime: start.value,
          endTime: end.value,
          title: title.value,
          internalParticipants: internal.value,
          externalParticipants: external.value,
          serviceIds: [...selectedServices].sort(),
          equipmentIds: [...selectedEquipment].sort(),
          cateringParticipants: cateringParticipants.value,
          packageSelection,
          itemQuantities,
          allocations: allocationRows,
          dietaryRequirements: dietaryRequirements.value,
          specialRequirements: specialRequirements.value,
          activeStep,
        });
      };
      scheduleDraftSave = (options = {}) => {
        draftDirty = true;
        if (draftTimer) clearTimeout(draftTimer);
        if (options?.immediate === true) {
          saveDraft();
          return;
        }
        draftTimer = setTimeout(saveDraft, 400);
      };
    }

    let startAttempted = false;
    markDraftEdited = () => {
      if (!isCurrentEditor() || workflowMutationPending || !requestWorkflow) return;
      scheduleDraftSave({ immediate: !startAttempted });
      if (startAttempted) return;
      startAttempted = true;
      void requestWorkflow.ensureStarted().catch((error) => {
        if (!isCurrentEditor()) return;
        if (authorityFailureCode(error)) invalidateEditorAuthority(error);
        else {
          status.className = 'error-box';
          status.textContent = errorMessage(error);
        }
      });
    };
    const onDraftInput = (event) => {
      if (event.target !== roomSearch && event.target !== suitableOnly) markDraftEdited();
    };
    root.addEventListener('input', onDraftInput);
    root.addEventListener('change', onDraftInput);

    function lockDraftMutation() {
      workflowMutationPending = true;
      discardDraft.disabled = true;
      const controls = [...root.querySelectorAll('input, select, textarea')]
        .map((control) => ({ control, disabled: control.disabled }));
      controls.forEach(({ control }) => { control.disabled = true; });
      return () => {
        workflowMutationPending = false;
        discardDraft.disabled = false;
        controls.forEach(({ control, disabled }) => { control.disabled = disabled; });
      };
    }

    discardDraft.addEventListener('click', () => {
      if (!isCurrentEditor() || workflowMutationPending || !requestWorkflow) return;
      const dismiss = button(t('common.cancel'));
      const confirm = button(t('production.employee.discardDraft'), { className: 'danger' });
      const dialog = openDialog({
        title: t('production.employee.discardDraftTitle'),
        description: t('production.employee.discardDraftDescription'),
        actions: [dismiss, confirm],
        labelledById: 'productionDiscardDraftTitle',
      });
      authoritySurfaces.track(dialog);
      dismiss.addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => {
        if (isCurrentEditor()) discardDraft.focus();
      }, { once: true });
      confirm.addEventListener('click', async () => {
        if (!isCurrentEditor() || workflowMutationPending || !dialog.isConnected) return;
        const unlock = lockDraftMutation();
        confirm.disabled = true;
        dialog.close();
        try {
          await requestWorkflow.abandon();
          if (!isCurrentEditor()) return;
          draftDirty = false;
          if (draftTimer) clearTimeout(draftTimer);
          if (!sourceRequest) draftStore?.clear?.();
          showToast(t('production.employee.draftDiscarded'));
          const replacementGeneration = editorRenderGeneration + 1;
          await renderRequest();
          if (replacementGeneration === editorRenderGeneration
            && document.documentElement.dataset.sessionLocked !== 'true') {
            appRoot.querySelector('#productionTitle')?.focus();
          }
        } catch (error) {
          if (!isCurrentEditor()) return;
          if (authorityFailureCode(error)) invalidateEditorAuthority(error);
          else {
            status.className = 'error-box';
            status.textContent = errorMessage(error);
          }
        } finally {
          unlock();
        }
      });
    });

    checkAvailability.addEventListener('click', async () => {
      if (!isCurrentEditor()) return;
      const selectedRoom = rooms.find((entry) => entry.id === room.value);
      if (selectedRoom && !isProductionTimeZone(productionRequestRoomTimeZone(selectedRoom, requestCatalog))) {
        status.className = 'error-box';
        status.textContent = t('production.employee.timeZoneUnavailable');
        return;
      }
      const window = currentAvailabilityWindow();
      if (!window || Date.parse(window.startsAt) <= Date.now()) {
        status.className = 'error-box';
        status.textContent = t('production.employee.validation');
        return;
      }
      if (!validateRequestDuration(window)) return;
      const availabilityRequestGeneration = ++availabilityGeneration;
      const key = availabilityKey(window);
      verifiedAvailabilityKey = null;
      availabilityState = 'checking';
      availabilityStateKey = key;
      submit.disabled = true;
      checkAvailability.disabled = true;
      status.className = 'muted';
      status.textContent = t('production.employee.checkingAvailability');
      renderRoomControls();
      try {
        const result = await persistence.checkRoomAvailability(window, isResubmission ? sourceRequest.id : null);
        if (!isCurrentEditor()
          || availabilityRequestGeneration !== availabilityGeneration
          || key !== availabilityKey(currentAvailabilityWindow())) return;
        if (!result.available) {
          availabilityState = 'occupied';
          status.className = 'error-box';
          status.textContent = t('production.employee.availabilityOccupied');
          renderRoomControls();
          return;
        }
        verifiedAvailabilityKey = key;
        availabilityState = 'available';
        submit.disabled = !resubmissionVersionCurrent;
        status.className = 'info-box';
        status.textContent = t('production.employee.availabilityAvailable');
        roomSelectionPanel.removeAttribute('aria-invalid');
        renderRoomControls();
        renderActiveStep();
        requestAnimationFrame(() => checkAvailability.focus());
      } catch (error) {
        if (authorityFailureCode(error)) {
          invalidateEditorAuthority(error);
          return;
        }
        if (!isCurrentEditor() || availabilityRequestGeneration !== availabilityGeneration) return;
        availabilityState = 'error';
        status.className = 'error-box';
        status.textContent = t('production.employee.availabilityError');
        renderRoomControls();
      } finally {
        if (isCurrentEditor() && availabilityRequestGeneration === availabilityGeneration) {
          checkAvailability.disabled = false;
        }
      }
    });

    submit.addEventListener('click', async () => {
      if (!isCurrentEditor() || workflowMutationPending) return;
      for (const entry of textFields) {
        clearControlValidation(entry.control);
        if (requestTextResult(entry.control.value, entry).error) {
          activeStep = entry.step;
          renderActiveStep();
          validateTextField(entry);
          return;
        }
      }
      const window = currentAvailabilityWindow();
      const internalParticipants = safeParticipantCount(internal.value);
      const externalParticipants = safeParticipantCount(external.value);
      const total = Number(internalParticipants) + Number(externalParticipants);
      const normalizedTitle = title.value.trim();
      const valid = window && isAvailabilityVerified(window) && resubmissionVersionCurrent
        && Date.parse(window.startsAt) > Date.now() && internalParticipants !== null
        && externalParticipants !== null && total >= 1 && total <= MAX_PARTICIPANTS
        && normalizedTitle.length >= 1 && normalizedTitle.length <= 160;
      if (!valid) {
        status.textContent = window && !isAvailabilityVerified()
          ? t('production.employee.availabilityRequired')
          : t('production.employee.validation');
        status.className = 'error-box';
        submit.disabled = true;
        return;
      }
      let catering;
      let allocations;
      try {
        catering = normalizeCateringEditorDraft({
          participantCount: cateringParticipants.value,
          packageSelection,
          itemQuantities,
          totalParticipants: total,
          catalog: requestCatalog,
          roomId: window.roomId,
        });
        allocations = normalizeAllocationEditorDraft({
          allocations: allocationRows,
          catalog: requestCatalog,
        });
      } catch {
        status.className = 'error-box';
        status.textContent = t('production.employee.validation');
        return;
      }
      submit.disabled = true;
      status.className = 'muted';
      status.textContent = t('production.employee.submitting');
      const unlockDraft = lockDraftMutation();
      try {
        const overrides = {
          title: normalizedTitle, roomId: window.roomId,
          startsAt: window.startsAt,
          endsAt: window.endsAt,
          internalParticipants,
          externalParticipants,
          serviceIds: [...selectedServices].sort(),
          ...(Array.isArray(requestCatalog.equipment)
            ? { equipmentIds: [...selectedEquipment].sort() } : {}),
          catering,
          dietaryRequirements: dietaryRequirements.value.trim() || null,
          specialRequirements: specialRequirements.value.trim() || null,
          allocations,
        };
        let submittedRequest;
        if (isResubmission) {
          submittedRequest = await persistence.resubmitRequest(
            sourceRequest.id,
            sourceRequest.version,
            compositionDraft(sourceRequest, requestCatalog, overrides),
          );
        } else {
          const workflowId = await requestWorkflow.ensureStarted();
          if (!isCurrentEditor()) return;
          submittedRequest = await persistence.createRequest(compositionDraft(
            sourceRequest, requestCatalog, overrides,
          ), { workflowId });
          requestWorkflow.finish();
        }
        if (!isCurrentEditor()) return;
        submissionNotice = Object.freeze({
          requestId: submittedRequest.id,
          title: submittedRequest.details?.title || normalizedTitle,
          type: isResubmission ? 'resubmitted' : 'sent',
        });
        status.textContent = t('production.employee.submitted');
        if (!sourceRequest && draftStore) {
          draftDirty = false;
          if (draftTimer) clearTimeout(draftTimer);
          draftTimer = null;
          draftStore.clear();
        }
        verifiedAvailabilityKey = null;
        if (typeof onNavigate === 'function') onNavigate('requests');
        showToast(t('production.employee.submitted'));
      } catch (error) {
        if (authorityFailureCode(error)) {
          invalidateEditorAuthority(error);
          return;
        }
        if (!isCurrentEditor()) return;
        submissionFailed = true;
        invalidateAvailability();
        status.className = 'error-box';
        status.textContent = errorMessage(error);
        if (error?.cause?.code === 'HTTP_409') {
          if (isResubmission) {
            resubmissionVersionCurrent = false;
            try {
              const requests = await persistence.listOwnRequests();
              if (!isCurrentEditor()) return;
              const currentRequest = requests.find((entry) => entry.id === sourceRequest.id);
              if (currentRequest?.status === 'Change Requested'
                  && Number.isSafeInteger(currentRequest.version)
                  && currentRequest.version > sourceRequest.version) {
                sourceRequest = currentRequest;
                resubmissionVersionCurrent = true;
              }
            } catch (refreshError) {
              if (authorityFailureCode(refreshError)) {
                invalidateEditorAuthority(refreshError);
                return;
              }
              if (!isCurrentEditor()) return;
            }
          }
          activeStep = 2;
          renderActiveStep();
          focusStep();
        } else {
          (isResubmission ? recheckRoom : inspectRequests).focus();
        }
      } finally {
        unlockDraft();
        if (isCurrentEditor()) {
          submit.disabled = !isAvailabilityVerified() || !resubmissionVersionCurrent;
        }
      }
    });
  }

  async function renderRequests() {
    clear(appRoot);
    setPageHeading(t('production.employee.requestsTitle'), t('production.employee.requestsSubtitle'));
    const root = el('section', { className: 'card' }, [
      el('p', { className: 'muted', text: t('production.common.loading') }),
    ]);
    appRoot.appendChild(root);
    let refreshGeneration = 0;
    let hasCommittedProjection = false;
    let committedProjectionGeneration = 0;
    let interactiveProjectionGeneration = 0;
    let authorityProjectionInvalid = false;
    let pendingSubmissionFocusRequestId = null;
    let requestDisplay = 'list';
    const detailState = new Set();
    let calendarReference = null;
    const isActiveSurface = () => (
      root.isConnected
      && document.documentElement.dataset.sessionLocked !== 'true'
      && !authorityProjectionInvalid
    );
    const isCurrent = (generation) => (
      generation === refreshGeneration
      && isActiveSurface()
    );
    const isInteractiveProjection = (generation) => (
      generation === interactiveProjectionGeneration
      && isActiveSurface()
    );
    const invalidateAuthorityProjection = (error) => {
      authorityProjectionInvalid = true;
      refreshGeneration += 1;
      closeDetachedPrintWindows();
      requestMutations.clear();
      hasCommittedProjection = false;
      committedProjectionGeneration = 0;
      interactiveProjectionGeneration = 0;
      pendingSubmissionFocusRequestId = null;
      detailState.clear();
      authoritySurfaces.closeAll();
      if (onAuthorityFailure?.(error)) return true;
      if (!root.isConnected) return false;
      clear(root);
      root.removeAttribute('aria-busy');
      const status = el('p', {
        className: 'error-box',
        text: errorMessage(error),
        attrs: { tabindex: '-1', role: 'status' },
      });
      root.appendChild(status);
      requestAnimationFrame(() => {
        if (authorityProjectionInvalid && root.isConnected) status.focus();
      });
      return true;
    };
    const restorePendingSubmissionFocus = (generation) => {
      const requestId = pendingSubmissionFocusRequestId;
      if (!requestId) return;
      requestAnimationFrame(() => {
        if (!isCurrent(generation) || pendingSubmissionFocusRequestId !== requestId) return;
        const activeElement = document.activeElement;
        if (activeElement !== document.body && activeElement !== document.documentElement) {
          pendingSubmissionFocusRequestId = null;
          return;
        }
        const target = [...root.querySelectorAll('[data-production-request-id]')]
          .find((card) => card.dataset.productionRequestId === requestId)
          || root.querySelector(':scope > .error-box')
          || document.getElementById('viewTitle');
        pendingSubmissionFocusRequestId = null;
        target?.focus();
      });
    };
    const renderSubmissionNotice = (generation) => {
      const currentNotice = submissionNotice;
      if (!currentNotice) return;
      const notice = el('aside', {
        className: 'ux-submission-success',
        dataset: { uxSubmissionSuccess: 'true' },
        attrs: { role: 'status', tabindex: '-1' },
      });
      const copy = el('div', {}, [
        el('strong', { text: t(currentNotice.type === 'resubmitted'
          ? 'submission.resubmittedTitle' : 'submission.sentTitle') }),
        el('p', { text: currentNotice.title }),
        el('p', { text: t(currentNotice.type === 'resubmitted'
          ? 'submission.resubmittedText' : 'submission.sentText') }),
      ]);
      const close = button(t('common.close'));
      close.addEventListener('click', () => {
        if (submissionNotice === currentNotice) submissionNotice = null;
        notice.remove();
        if (isInteractiveProjection(generation)) {
          [...root.querySelectorAll('[data-production-request-id]')]
            .find((card) => card.dataset.productionRequestId === currentNotice.requestId)
            ?.focus();
        } else if (isCurrent(generation)) {
          root.querySelector('.error-box')?.focus();
        } else if (isActiveSurface() && interactiveProjectionGeneration === 0) {
          pendingSubmissionFocusRequestId = currentNotice.requestId;
        }
      });
      notice.append(copy, close);
      root.prepend(notice);
      // Announce the mounted result without overriding a later keyboard action.
      const active = document.activeElement;
      if (isCurrent(generation) && notice.isConnected
        && (active === document.body || active === document.getElementById('viewTitle'))) notice.focus();
    };

    async function refresh(focusRequestId = null, refreshControl = null) {
      const generation = ++refreshGeneration;
      if (!isCurrent(generation)) return;
      closeDetachedPrintWindows();
      interactiveProjectionGeneration = 0;
      if (hasCommittedProjection) {
        root.setAttribute('aria-busy', 'true');
      } else {
        clear(root);
        root.appendChild(el('p', { className: 'muted', text: t('production.common.loading') }));
      }
      try {
        const [nextCatalog, requests] = await Promise.all([
          persistence.loadCatalog(), persistence.listOwnRequests(),
        ]);
        if (!isCurrent(generation)) return;
        const [changes, roomContexts] = await Promise.all([
          loadOpenBookingChanges(requests, persistence),
          loadMissingRequestRoomContexts(requests, nextCatalog, persistence),
        ]);
        if (!isCurrent(generation)) return;
        if (submissionNotice) {
          const submitted = requests.find(request => request.id === submissionNotice.requestId);
          if (!submitted || !['Submitted', 'In Review'].includes(submitted.status)) submissionNotice = null;
        }
        const restoreRefreshFocus = refreshControl !== null && document.activeElement === refreshControl;
        catalog = nextCatalog;
        authorityProjectionInvalid = false;
        clear(root);
        root.removeAttribute('aria-busy');
        hasCommittedProjection = true;
        committedProjectionGeneration = generation;
        interactiveProjectionGeneration = generation;
        const refreshButton = button(t('production.common.refresh'));
        refreshButton.addEventListener('click', () => { void refresh(null, refreshButton); });
        if (!requests.length) {
          root.appendChild(el('div', { className: 'button-row' }, [refreshButton]));
          root.appendChild(el('p', { className: 'info-box', text: t('requests.none') }));
          if (restoreRefreshFocus) refreshButton.focus();
          renderSubmissionNotice(generation);
          restorePendingSubmissionFocus(generation);
          return;
        }
        if (focusRequestId) requestDisplay = 'list';
        const calendarProjection = projectServerRequestCalendar(
          requests, nextCatalog, roomContexts,
        );
        calendarReference ||= initialServerRequestCalendarMonth(calendarProjection);
        const listButton = button(t('requests.list'), {
          attrs: { 'aria-pressed': String(requestDisplay === 'list') },
        });
        const calendarButton = button(t('requests.calendar'), {
          attrs: { 'aria-pressed': String(requestDisplay === 'calendar') },
        });
        const displayControls = el('div', {
          className: 'segmented',
          attrs: { role: 'group', 'aria-label': t('production.employee.requestDisplay') },
        }, [listButton, calendarButton]);
        root.appendChild(el('section', { className: 'toolbar' }, [refreshButton, displayControls]));
        const listSection = el('section', {
          className: 'request-list',
          attrs: { 'aria-label': t('requests.list') },
        });
        const calendarHost = el('div');
        root.append(listSection, calendarHost);
        const showDisplay = (nextDisplay) => {
          requestDisplay = nextDisplay;
          const showCalendar = requestDisplay === 'calendar';
          listButton.setAttribute('aria-pressed', String(!showCalendar));
          calendarButton.setAttribute('aria-pressed', String(showCalendar));
          listSection.hidden = showCalendar;
          calendarHost.hidden = !showCalendar;
          if (!showCalendar) return;
          calendarHost.replaceChildren(renderServerRequestCalendar({
            projection: calendarProjection,
            reference: calendarReference,
            onReferenceChange: (nextReference) => {
              calendarReference = nextReference;
              showDisplay('calendar');
            },
            onSelect: (target) => {
              showDisplay('list');
              requestAnimationFrame(() => {
                if (!isCurrent(generation)) return;
                [...listSection.querySelectorAll('[data-production-request-id]')]
                  .find((candidate) => candidate.dataset.productionRequestId === target.id)
                  ?.focus();
              });
            },
          }));
        };
        listButton.addEventListener('click', () => showDisplay('list'));
        calendarButton.addEventListener('click', () => showDisplay('calendar'));
        for (const [index, request] of requests.entries()) {
          let card = null;
          const isActiveCard = () => isActiveSurface() && card?.isConnected;
          const isCurrentCard = () => (
            isInteractiveProjection(generation) && card?.isConnected
          );
          const withGuestRoomContext = async (target, action, { onAbort = null } = {}) => {
            try {
              const prepared = await loadCoherentRequestRoomContext(
                target, nextCatalog, persistence, { projection: 'guest' },
              );
              if (!isCurrentCard()) {
                onAbort?.();
                return;
              }
              if (!prepared) {
                onAbort?.();
                showToast(t('production.error.conflict'));
                return;
              }
              return await action(target, prepared.currentRoomContext);
            } catch (caught) {
              onAbort?.();
              if (authorityFailureCode(caught)) invalidateAuthorityProjection(caught);
              else if (isCurrentCard()) showToast(errorMessage(caught));
            }
          };
          const reconcileMutation = async (tracked, caught = null) => {
            if (authorityFailureCode(caught)) {
              invalidateAuthorityProjection(caught);
              return;
            }
            if (!caught && submissionNotice?.requestId === request.id) submissionNotice = null;
            if (!isActiveSurface() || tracked.reconciled) return;
            tracked.reconciled = true;
            if (requestMutations.get(request.id) === tracked) {
              requestMutations.delete(request.id);
            }
            if (!tracked.notified) {
              tracked.notified = true;
              showToast(caught
                ? errorMessage(caught)
                : t('production.employee.cancelled'));
            }
            await refresh(request.id);
          };
          const printGuest = (target, onAbort = null) => {
            const printWindow = openDetachedPrintWindow();
            if (!printWindow) {
              showToast(t('guest.popupBlocked'));
              return undefined;
            }
            return withGuestRoomContext(target, (preparedTarget, currentRoomContext) => (
              printRequest(preparedTarget, currentRoomContext, printWindow)
            ), { onAbort: () => { closeDetachedPrintWindow(printWindow); onAbort?.(); } });
          };
          card = requestCard(request, nextCatalog, roomContexts[index], changes[index], {
            detailState,
            mutationInFlight: () => requestMutations.has(request.id),
            onCancelConfirmation: (target, confirmAction) => {
              authoritySurfaces.track(openEmployeeCancellationConfirmation(target, confirmAction));
            },
            onCancel: async (requestId) => {
              const mutation = beginRequestMutation(requestId, 'cancel', () => (
                persistence.transitionRequest(requestId, { transition: 'cancel' }, request)
              ));
              if (!mutation) return;
              try {
                await mutation.promise;
                await reconcileMutation(mutation);
              } catch (error) {
                await reconcileMutation(mutation, error);
              }
            },
            onChange: async (target) => {
              const interaction = reserveRequestMutation(target.id, 'proposal');
              if (!interaction) return;
              const interactionGeneration = refreshGeneration;
              const isCurrentInteraction = () => (
                interactionGeneration === refreshGeneration && isCurrentCard()
              );
              const releaseProposal = async ({ reconcile = true } = {}) => {
                if (requestMutations.get(target.id) !== interaction) return false;
                requestMutations.delete(target.id);
                if (reconcile && typeof activeRequestsRefresh === 'function') {
                  await activeRequestsRefresh(target.id);
                }
                return true;
              };
              try {
                const prepared = await loadCoherentRequestRoomContext(
                  target, nextCatalog, persistence,
                );
                if (!isCurrentInteraction()) {
                  await releaseProposal();
                  return;
                }
                if (!prepared) {
                  showToast(t('production.error.conflict'));
                  await releaseProposal();
                  return;
                }
                const proposalPersistence = Object.freeze({
                  proposeBookingChange: (...args) => {
                    if (requestMutations.get(target.id) !== interaction) {
                      return Promise.reject(new TypeError('PRODUCTION_REQUEST_MUTATION_STALE'));
                    }
                    interaction.promise = Promise.resolve()
                      .then(() => persistence.proposeBookingChange(...args));
                    return interaction.promise;
                  },
                });
                const dialog = openProductionBookingChangeDialog({
                  request: target,
                  catalog: prepared.catalog,
                  currentRoomContext: prepared.currentRoomContext,
                  persistence: proposalPersistence,
                  refresh: async (requestId) => {
                    if (await releaseProposal({ reconcile: false })
                      && typeof activeRequestsRefresh === 'function') {
                      await activeRequestsRefresh(requestId);
                    }
                  },
                  errorMessage,
                  onAuthorityFailure: invalidateAuthorityProjection,
                });
                if (!dialog) {
                  await releaseProposal();
                  return;
                }
                authoritySurfaces.track(dialog);
                dialog.addEventListener('close', () => {
                  void releaseProposal();
                }, { once: true });
              } catch (caught) {
                const shouldNotify = isCurrentInteraction();
                await releaseProposal({ reconcile: !authorityFailureCode(caught) });
                if (authorityFailureCode(caught)) invalidateAuthorityProjection(caught);
                else if (shouldNotify) showToast(errorMessage(caught));
              }
            },
            onGuestInfo: (target, _roomContext, control) => withGuestRoomContext(target, (preparedTarget, currentRoomContext) => {
              const dialog = openGuestInfo(preparedTarget, currentRoomContext, (onAbort) => printGuest(preparedTarget, onAbort));
              // Loading disables the trigger, so native dialog focus capture can
              // observe the body instead. Restore the explicit current card owner.
              dialog.addEventListener('close', () => {
                if (isCurrentCard() && control.isConnected && !control.disabled) control.focus();
              }, { once: true });
              return dialog;
            }),
            onHistory: async (target, control) => {
              const interactionGeneration = refreshGeneration;
              const isCurrentInteraction = () => (
                interactionGeneration === refreshGeneration && isCurrentCard()
              );
              control.disabled = true;
              try {
                const entries = await persistence.loadRequestHistory(target.id);
                if (!isCurrentInteraction() || !control.isConnected) return;
                const content = renderServerRequestHistory(entries);
                const close = button(t('common.close'));
                const dialog = openDialog({
                  title: t('production.manager.historyTab'), content, actions: [close],
                  labelledById: `employeeHistory-${target.id}`,
                });
                authoritySurfaces.track(dialog);
                dialog.addEventListener('close', () => {
                  if (isCurrentInteraction() && control.isConnected) control.focus();
                }, { once: true });
                close.addEventListener('click', () => dialog.close());
              } catch (error) {
                if (authorityFailureCode(error)) invalidateAuthorityProjection(error);
                else if (isCurrentInteraction()) showToast(errorMessage(error));
              } finally {
                if (isActiveCard() && control.isConnected) control.disabled = false;
              }
            },
            onPrint: (target) => printGuest(target),
            onRepeat: (target) => queueRequest(target),
            onResubmit: (target) => queueRequest(target, { resubmit: true }),
          });
          listSection.appendChild(card);
          const activeMutation = requestMutations.get(request.id);
          if (activeMutation?.kind === 'cancel' && activeMutation.promise) {
            activeMutation.promise.then(
              () => { void reconcileMutation(activeMutation); },
              (caught) => { void reconcileMutation(activeMutation, caught); },
            );
          }
        }
        showDisplay(requestDisplay);
        if (restoreRefreshFocus) refreshButton.focus();
        renderSubmissionNotice(generation);
        restorePendingSubmissionFocus(generation);
        if (focusRequestId) {
          requestAnimationFrame(() => {
            if (!isCurrent(generation)) return;
            [...root.querySelectorAll('[data-production-request-id]')]
              .find((card) => card.dataset.productionRequestId === focusRequestId)
              ?.focus();
          });
        }
      } catch (error) {
        const authorityFailure = authorityFailureCode(error) !== null;
        if (authorityFailure) {
          invalidateAuthorityProjection(error);
          return;
        }
        if (generation !== refreshGeneration || !root.isConnected) return;
        if (!isCurrent(generation)) return;
        root.removeAttribute('aria-busy');
        if (hasCommittedProjection && focusRequestId === null) {
          interactiveProjectionGeneration = committedProjectionGeneration;
          showToast(t('production.employee.loadError'));
          restorePendingSubmissionFocus(generation);
          return;
        }
        hasCommittedProjection = false;
        committedProjectionGeneration = 0;
        interactiveProjectionGeneration = 0;
        clear(root);
        root.appendChild(el('p', {
          className: 'error-box',
          text: t('production.employee.loadError'),
          attrs: { tabindex: '-1' },
        }));
        renderSubmissionNotice(generation);
        restorePendingSubmissionFocus(generation);
      }
    }

    activeRequestsRefresh = refresh;
    await refresh();
  }

  return Object.freeze({
    renderRequest,
    renderRequests,
    hasDraft: () => Boolean(draftStore?.has?.()),
    restoreDraft: () => {
      if (typeof onNavigate === 'function') onNavigate('employee');
      else void renderRequest();
    },
  });
}
