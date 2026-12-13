import { pavurelFunctionalIcon } from '../core/pavurel-functional-icon.js';
import { microsoftSignInControl } from '../core/microsoft-sign-in-control.js';
import { REQUEST_STATUS } from '../core/domain.js';
import { formatDateTime, formatNumber, language, locale, setLanguage, t } from '../core/i18n.js';
import {
  button,
  clear,
  clearTransientFeedback,
  el,
  field,
  openDialog,
  showToast,
} from '../core/ui.js';
import { kpi } from '../shared/application-presentation.js';
import { notificationText } from '../shared/notification-presentation.js';
import { closeDetachedPrintWindows } from '../shared/detached-print-window.js';
import { authorityFailureCode } from '../shared/authority-failure.js';
import { PRODUCTION_AUTH_STATUS } from './production-session.js';
import { TENANT_PRESENTATION_FALLBACK } from './tenant-presentation-api.js';
import { applyTenantPresentationToDocument } from './tenant-presentation-runtime.js';
import { formatRequestDateTime, requestOccursToday } from './welcome-projection.js';
import { mountAuthenticationPage } from '../shared/authentication-page.js';

let bootstrapAuthenticationPage = null;

export function renderAppBootstrapLoading() {
  bootstrapAuthenticationPage?.dispose();
  const appRoot = document.getElementById('app');
  const navigationRoot = document.getElementById('primaryNavigation');
  const mainRoot = document.getElementById('mainContent');
  applyTenantPresentationToDocument(document, TENANT_PRESENTATION_FALLBACK);
  document.getElementById('skipLink').textContent = t('a11y.skip');
  document.getElementById('brandSubtitle').textContent = t('app.internalServices');
  document.getElementById('viewTitle').textContent = t('auth.production.loadingTitle');
  document.getElementById('viewSubtitle').textContent = t('auth.production.loadingText');
  document.getElementById('sidebarFooter').textContent = '';
  clear(navigationRoot);
  navigationRoot.setAttribute('aria-label', t('a11y.mainNav'));
  clear(appRoot);
  mainRoot.setAttribute('aria-busy', 'true');
  const status = el('section', {
    className: 'card',
    attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
  }, [
    el('h2', { text: t('auth.production.loadingTitle') }),
    el('p', { text: t('auth.production.loadingText') }),
  ]);
  bootstrapAuthenticationPage = mountAuthenticationPage({ content: status, surface: 'customer' });
  bootstrapAuthenticationPage.element.querySelector('main').setAttribute('aria-busy', 'true');
}

export function createAppShell({
  context,
  employee,
  manager,
  tenantAdmin = null,
  authentication = null,
  tenantPresentation = null,
  onViewChange = null,
}) {
  if (onViewChange !== null && typeof onViewChange !== 'function') {
    throw new TypeError('APP_SHELL_VIEW_CHANGE_HANDLER_INVALID');
  }
  if (context.isDemoRuntime() && (authentication?.createAccountSecurityView || authentication?.createPendingAuthenticationView)) {
    throw new TypeError('CUSTOMER_ACCOUNT_PRESENTATION_REQUIRES_PRODUCTION');
  }
  bootstrapAuthenticationPage?.dispose();
  bootstrapAuthenticationPage = null;

  const appRoot = document.getElementById('app');
  const navigationRoot = document.getElementById('primaryNavigation');
  const titleRoot = document.getElementById('viewTitle');
  const subtitleRoot = document.getElementById('viewSubtitle');
  let view = 'welcome';
  let renderedLanguage = language();
  let authenticationPage = null;
  if ((context.tenantStatus?.() === 'onboarding'
    || !context.isDemoRuntime() && context.tenantStatus?.() === 'ready')
    && context.canManageTenantUsers() && tenantAdmin) view = 'tenantAdmin';
  let renderRevision = 0;

  function closeAuthorityDialogs() {
    document.querySelectorAll('dialog[open]:not([data-inactivity-lock="true"])').forEach((dialog) => {
      try {
        dialog.close?.();
      } finally {
        dialog.replaceChildren();
        dialog.remove();
      }
    });
  }

  function sessionLocked() {
    return document.documentElement.dataset.sessionLocked === 'true';
  }

  function invalidatePendingRender() {
    renderRevision += 1;
    manager?.invalidateEditor?.();
  }

  function invalidateAuthorityProjection(error) {
    if (context.isDemoRuntime() && document.documentElement.dataset.demoContextSwitching === 'true') {
      return false;
    }
    const code = authorityFailureCode(error);
    if (!code || !context.invalidateAuthority(error)) return false;
    tenantAdmin?.invalidateEditor?.();
    invalidatePendingRender();
    tenantPresentation?.invalidateAuthority?.();
    applyTenantPresentationToDocument(document, TENANT_PRESENTATION_FALLBACK);
    view = 'welcome';
    closeDetachedPrintWindows();
    clearTransientFeedback(document, globalThis);
    document.querySelector('[data-demo-security]')?.remove();
    clear(appRoot);
    clear(navigationRoot);
    closeAuthorityDialogs();
    onViewChange?.('welcome');
    document.getElementById('mainContent').removeAttribute('aria-busy');
    const message = t(code === 'HTTP_401' ? 'production.error.session' : 'production.error.forbidden');
    titleRoot.textContent = t('auth.production.signInTitle');
    subtitleRoot.textContent = message;
    const status = el('p', {
      className: 'error-box',
      text: message,
      attrs: {
        role: 'status',
        tabindex: '-1',
        'aria-live': 'assertive',
        'aria-atomic': 'true',
      },
      dataset: { authorityInvalid: 'true' },
    });
    appRoot.appendChild(status);
    requestAnimationFrame(() => {
      if (status.isConnected && !sessionLocked()) status.focus();
    });
    return true;
  }

  function setPageHeading(title, subtitle) {
    if (sessionLocked()) return;
    titleRoot.textContent = title;
    subtitleRoot.textContent = subtitle;
  }

  function serverViewAllowed(nextView) {
    if (nextView === 'welcome') return true;
    if (!context.isAuthenticated() || context.isAwaitingActivation?.()) return false;
    if ((nextView === 'employee' || nextView === 'requests') && employee) return true;
    if (nextView === 'manager' && context.isManager() && manager) return true;
    if (nextView === 'tenantAdmin' && context.canManageTenantUsers() && tenantAdmin) return true;
    return false;
  }

  function setView(nextView) {
    if (sessionLocked()) {
      invalidatePendingRender();
      return;
    }
    if (view === 'tenantAdmin' && context.isAuthenticated()
      && tenantAdmin?.allowNavigation?.(() => setView(nextView)) === false) return;
    if (view === 'manager' && context.isAuthenticated()
      && manager?.allowNavigation?.(() => setView(nextView)) === false) return;
    if (!serverViewAllowed(nextView)) nextView = 'welcome';
    if (view !== nextView) clearTransientFeedback();
    onViewChange?.(nextView);
    view = nextView;
    render();
    const revision = renderRevision;
    const focusOwner = document.activeElement;
    requestAnimationFrame(() => {
      // A newer control/dialog focus or render owns the interaction now.
      if (revision !== renderRevision || sessionLocked()
        || document.activeElement !== focusOwner) return;
      titleRoot?.focus();
    });
  }

  function navButton(key, targetView) {
    const item = button(t(key), {
      className: `nav-item${view === targetView ? ' active' : ''}`,
      attrs: view === targetView ? { 'aria-current': 'page' } : {},
      dataset: { view: targetView },
    });
    const iconName = { welcome: 'dashboard', employee: 'add', requests: 'request', manager: 'coordination', tenantAdmin: 'settings' }[targetView];
    if (iconName) {
      item.classList.add('pavurel-icon-label');
      item.replaceChildren(pavurelFunctionalIcon(iconName, { variant: 'inverse' }), el('span', { text: t(key) }));
    }
    item.addEventListener('click', () => setView(targetView));
    return el('li', {}, item);
  }

  function profileRoleLabel() {
    if (context.isManager() && context.canManageTenantUsers()) return t('profile.role.managerTenantAdmin');
    if (context.isManager()) return t('profile.role.manager');
    if (context.canManageTenantUsers()) return t('profile.role.tenantAdmin');
    return t('profile.role.employee');
  }

  function profileNavigationItem() {
    const initials = context.initials();
    const fullName = context.fullName();
    const profileButton = button(initials ? `${initials} · ${t('nav.profile')}` : t('nav.profile'), {
      className: 'nav-item',
      attrs: {
        'aria-haspopup': 'dialog',
        'aria-label': fullName ? t('a11y.loggedIn', { name: fullName }) : t('nav.profile'),
      },
    });
    profileButton.addEventListener('click', openProfile);
    return el('li', {}, profileButton);
  }

  function renderNavigation() {
    if (sessionLocked()) return;
    applyTenantPresentationToDocument(
      document,
      tenantPresentation?.current?.() || TENANT_PRESENTATION_FALLBACK,
    );
    document.getElementById('skipLink').textContent = t('a11y.skip');
    document.getElementById('brandSubtitle').textContent = t('app.internalServices');
    clear(navigationRoot);
    const list = el('ul', { className: 'nav-list' });

    if (context.isAuthenticated() && !context.isAwaitingActivation?.()) {
      list.append(navButton('nav.welcome', 'welcome'));
      if (employee) {
        list.append(
          navButton('nav.newRequest', 'employee'),
          navButton('nav.myRequests', 'requests'),
        );
      }
      if (context.isManager() && manager) list.append(navButton('nav.manager', 'manager'));
      if (context.canManageTenantUsers() && tenantAdmin) {
        list.append(navButton('nav.tenantAdmin', 'tenantAdmin'));
      }
      list.append(profileNavigationItem());
    }

    navigationRoot.appendChild(list);
    navigationRoot.setAttribute('aria-label', t('a11y.mainNav'));
    document.getElementById('sidebarFooter').textContent = context.isDemoRuntime() ? t('app.demoShared') : '';
  }

  async function signOut(logout) {
    if (sessionLocked() || logout.disabled) return;
    logout.disabled = true;
    closeDetachedPrintWindows();
    try {
      if (!authentication) throw new Error('AUTHENTICATION_RUNTIME_UNAVAILABLE');
      await authentication.signOut();
    } catch (error) {
      if (invalidateAuthorityProjection(error)) return;
      logout.disabled = false;
      showToast(t('auth.production.logoutFailed'));
    }
  }

  function renderAwaitingActivation() {
    setPageHeading(t('auth.production.awaitingTitle'), t('auth.production.awaitingText'));
    const logout = button(t('profile.logout'), { className: 'primary' });
    logout.addEventListener('click', () => signOut(logout));
    appRoot.appendChild(el('div', { className: 'button-row' }, [logout]));
  }

  function renderProductionAuthentication() {
    const showEntry = content => {
      if (context.isDemoRuntime()) { appRoot.appendChild(content); return; }
      authenticationPage?.dispose();
      authenticationPage = mountAuthenticationPage({ content, surface: 'customer' });
    };
    if (context.isAuthenticated()) {
      setPageHeading(t('auth.production.signedInTitle'), t('auth.production.signedInText'));
      const details = el('dl', { className: 'details-list' }, [
        el('dt', { text: t('profile.role') }),
        el('dd', { text: profileRoleLabel() }),
      ]);
      appRoot.appendChild(el('section', { className: 'card' }, [details]));
      return;
    }

    if (context.authenticationStatus() === PRODUCTION_AUTH_STATUS.UNAVAILABLE) {
      setPageHeading(t('auth.production.unavailableTitle'), t('auth.production.unavailableText'));
      const retry = button(t('auth.production.retry'), { className: 'primary' });
      retry.addEventListener('click', () => globalThis.location.reload());
      showEntry(el('section', { className: 'card' }, [
        el('p', { text: t('auth.production.unavailableText') }),
        el('div', { className: 'button-row' }, [retry]),
      ]));
      return;
    }

    if (typeof authentication?.createSignInView === 'function') {
      setPageHeading(t('customerAuth.pageTitle'), t('customerAuth.pageText'));
      const signInView = authentication.createSignInView();
      showEntry(signInView.element);
      signInView.update(); return;
    }
    setPageHeading(t('auth.production.signInTitle'), t('auth.production.signInText'));
    const signIn = microsoftSignInControl({ label: t('auth.production.signInAction') });
    signIn.addEventListener('click', () => authentication?.signIn());
    showEntry(el('section', { className: 'card' }, [
      el('p', { text: t('auth.production.signInText') }),
      el('div', { className: 'button-row' }, [signIn]),
    ]));
  }

  function renderProjectionUnavailable() {
    setPageHeading(t('auth.production.unavailableTitle'), t('auth.production.unavailableText'));
    const retry = button(t('auth.production.retry'), { className: 'primary' });
    retry.addEventListener('click', () => globalThis.location.reload());
    appRoot.appendChild(el('section', { className: 'card' }, [
      el('p', { text: t('auth.production.unavailableText') }),
      el('div', { className: 'button-row' }, [retry]),
    ]));
  }

  async function renderWelcome(revision) {
    setPageHeading(t('nav.welcome'), t('welcome.subtitle'));
    let currentRequests;
    const [requestResult, referenceResult, notificationResult] = await Promise.allSettled([
      context.refreshRequests(),
      context.reloadReferenceData(),
      context.refreshNotifications(),
    ]);
    const authorityFailure = [requestResult, referenceResult, notificationResult]
      .find((result) => result.status === 'rejected' && authorityFailureCode(result.reason));
    if (authorityFailure) {
      invalidateAuthorityProjection(authorityFailure.reason);
      return;
    }
    if (revision !== renderRevision || view !== 'welcome') return;
    if (requestResult.status === 'rejected' || referenceResult.status === 'rejected') {
      clear(appRoot);
      renderProjectionUnavailable();
      return;
    }
    currentRequests = requestResult.value;
    const now = Date.now();
    const openCount = currentRequests.filter((request) => [
      REQUEST_STATUS.SUBMITTED,
      REQUEST_STATUS.IN_REVIEW,
      REQUEST_STATUS.CHANGE_REQUESTED,
    ].includes(request.status)).length;
    const upcoming = currentRequests.filter(
      (request) => request.status === REQUEST_STATUS.CONFIRMED && Date.parse(request.startsAt) >= now,
    );
    const next = [...upcoming]
      .sort((left, right) => left.startsAt.localeCompare(right.startsAt))[0];
    const firstName = String(context.profile.firstName || '').trim();
    const displayName = tenantPresentation?.current?.().presentation.displayName
      || TENANT_PRESENTATION_FALLBACK.presentation.displayName;

    setPageHeading(firstName ? t('welcome.greeting', { name: firstName }) : t('nav.welcome'), t('welcome.subtitle'));
    const hero = el('section', { className: 'welcome-hero', attrs: { 'aria-labelledby': 'viewTitle' } }, [
      el('p', { id: 'welcomeHeading', className: 'eyebrow', text: displayName }),
    ]);
    const heroActions = el('div', { className: 'button-row' });
    const newButton = button(t('welcome.new'), { className: 'primary' });
    newButton.addEventListener('click', () => setView('employee'));
    const requestButton = button(t('welcome.bookings'));
    requestButton.addEventListener('click', () => setView('requests'));
    heroActions.append(newButton, requestButton);
    if (employee?.hasDraft()) {
      const draftButton = button(t('draft.continue'));
      draftButton.addEventListener('click', employee.restoreDraft);
      heroActions.appendChild(draftButton);
    }
    hero.appendChild(heroActions);

    const overview = el('section', { className: 'dashboard-grid', attrs: { 'aria-label': t('welcome.open') } });
    overview.append(
      kpi(t('welcome.open'), openCount),
      kpi(t('welcome.upcoming'), upcoming.length),
      kpi(t('welcome.today'), upcoming.filter((request) => requestOccursToday({
        catalog: context.getCatalog(),
        request,
        now,
      })).length),
    );

    const nextSection = el('section', { className: 'card' }, [el('h3', { text: t('welcome.next') })]);
    if (next) {
      const startsAt = formatRequestDateTime({
        catalog: context.getCatalog(),
        request: next,
        locale: locale(),
      });
      const title = next.details?.title || t('production.common.requestId', { id: next.id });
      nextSection.append(
        el('p', {
          text: startsAt ? `${title} · ${startsAt}` : title,
        }),
        el('p', {
          text: context.localized(
            context.getCatalog().rooms.find((room) => room.id === next.roomId)?.name || next.roomId,
          ),
        }),
      );
    } else {
      nextSection.append(
        el('strong', { text: t('welcome.none') }),
        el('p', { text: t('welcome.noneText') }),
      );
    }

    const how = el('section', { className: 'card' }, [el('h3', { text: t('welcome.how') })]);
    const list = el('ol', { className: 'how-list' });
    [
      [t('welcome.s1'), t('welcome.s1d')],
      [t('welcome.s2'), t('welcome.s2d')],
      [t('welcome.s3'), t('welcome.s3d')],
      [t('welcome.s4'), t('welcome.s4d')],
    ].forEach(([heading, text]) => list.append(el('li', {}, [
      el('strong', { text: heading }),
      el('span', { text }),
    ])));
    how.appendChild(list);

    const notifications = el('section', { className: 'card' }, [
      el('h3', { text: t('welcome.notifications') }),
    ]);
    const notificationList = context.notifications(4);
    if (!notificationList.length) {
      notifications.appendChild(el('p', { className: 'muted', text: t('welcome.noNotifications') }));
    } else {
      notificationList.forEach((notification) => {
        const text = notificationText(notification);
        notifications.append(el('article', { className: 'notification-card' }, [
          el('strong', { text: text.title }),
          text.text ? el('p', { text: text.text }) : null,
          el('small', { text: formatDateTime(notification.at || notification.createdAt) }),
        ]));
      });
    }

    appRoot.append(hero, overview, nextSection, how, notifications);
  }

  function openProfile() {
    if (sessionLocked() || !context.isAuthenticated()) return;
    const content = el('section', { className: 'profile-content' });
    const dl = el('dl', { className: 'details-list' });
    const profileDetails = [
      [t('profile.displayName'), context.fullName() || t('profile.unavailable')],
      [t('profile.role'), profileRoleLabel()],
      [t('profile.tenant'), tenantPresentation?.current?.().presentation.displayName || t('profile.unavailable')],
    ];
    profileDetails.forEach(([term, value]) => dl.append(el('dt', { text: term }), el('dd', { text: value })));
    content.append(el('h3', { text: t('profile.personal') }), dl);

    const languageSelect = el('select');
    [['de', 'Deutsch'], ['en', 'English']]
      .forEach(([value, label]) => languageSelect.append(el('option', { value, text: label })));
    languageSelect.value = language();
    content.appendChild(field({
      id: 'profileLanguage',
      label: t('profile.language'),
      control: languageSelect,
      hint: t('profile.languageNote'),
    }));
    let dialog;
    const accountSecurityView=authentication?.createAccountSecurityView?.({ onClose: ()=>dialog?.close() }) ?? null;
    if (accountSecurityView) content.append(accountSecurityView.element);

    const help = button(t('profile.help'));
    const logout = context.isDemoRuntime() ? null : button(t('profile.logout'), { className: 'danger' });
    const close = button(t('common.close'), { className: 'primary' });
    dialog = openDialog({
      title: t('profile.title'),
      content,
      actions: [help, logout, close].filter(Boolean),
      labelledById: 'profileTitle',
    });
    if (accountSecurityView) dialog.addEventListener('close',()=>accountSecurityView.dispose(),{ once: true });
    close.addEventListener('click', () => dialog.close());
    help.addEventListener('click', () => {
      const interactionRevision = renderRevision;
      dialog.close();
      requestAnimationFrame(() => {
        if (
          interactionRevision === renderRevision
          && context.isAuthenticated()
          && !sessionLocked()
        ) openHelp();
      });
    });
    logout?.addEventListener('click', () => signOut(logout));
    languageSelect.addEventListener('change', () => {
      const nextLanguage = languageSelect.value;
      const changeLanguage = () => { setLanguage(nextLanguage); dialog.close(); };
      if (view === 'tenantAdmin' && tenantAdmin?.allowNavigation?.(changeLanguage) === false) {
        languageSelect.value = language();
        return;
      }
      if (view === 'manager' && manager?.allowNavigation?.(changeLanguage) === false) {
        languageSelect.value = language();
        return;
      }
      changeLanguage();
    });
  }

  function openHelp() {
    if (sessionLocked() || !context.isAuthenticated()) return;
    const content = el('section', { className: 'customer-help-content' });
    const search = el('input', { type: 'search', attrs: { maxlength: '160', autocomplete: 'off' } });
    content.appendChild(field({ id: 'helpSearch', label: t('help.search'), control: search }));
    const questions = el('div', { className: 'customer-help-questions' });
    const entries = [
      [t('help.noRoom'), t('help.noRoomText')],
      [t('help.cost'), t('help.costText')],
      [t('help.binding'), t('help.bindingText')],
      [t('help.special'), t('help.specialText')],
    ].map(([heading, text]) => {
      const node = el('details', { className: 'customer-help-question' }, [
        el('summary', { text: heading }), el('p', { text }),
      ]);
      questions.appendChild(node);
      return { node, text: `${heading} ${text}`.toLocaleLowerCase(locale()) };
    });
    const result = el('p', { attrs: { role: 'status', 'aria-live': 'polite' } });
    search.addEventListener('input', () => {
      const query = search.value.trim().toLocaleLowerCase(locale());
      const matches = entries.filter((entry) => { entry.node.hidden = !entry.text.includes(query); return !entry.node.hidden; });
      result.textContent = t(matches.length === 1 ? 'help.resultOne' : 'help.results', { count: formatNumber(matches.length) });
    });
    const unavailable = el('p', { id: 'helpContactUnavailable', text: t('help.contactUnavailable') });
    content.append(questions, result, el('section', { className: 'customer-help-contact' }, [
      el('h3', { text: t('help.contact') }), unavailable,
    ]));
    const close = button(t('common.close'));
    const send = button(t('help.send'), { className: 'primary', disabled: true,
      attrs: { 'aria-describedby': 'helpContactUnavailable' } });
    const dialog = openDialog({
      title: t('help.title'), description: t('help.subtitle'), content,
      actions: [close, send], labelledById: 'helpTitle',
    });
    close.addEventListener('click', () => dialog.close());
  }

  function render() {
    if (!sessionLocked() && context.isAuthenticated() && view === 'tenantAdmin'
      && tenantAdmin?.allowNavigation?.(render) === false) return;
    if (!sessionLocked() && context.isAuthenticated() && view === 'manager'
      && manager?.allowNavigation?.(render) === false) return;
    if (renderedLanguage !== language()) {
      clearTransientFeedback();
      renderedLanguage = language();
    }
    invalidatePendingRender();
    const revision = renderRevision;
    if (sessionLocked()) return;
    document.getElementById('mainContent').removeAttribute('aria-busy');
    clear(appRoot);
    renderNavigation();
    if (!context.isAuthenticated()) {
      renderProductionAuthentication();
      return;
    }
    authenticationPage?.dispose(); authenticationPage = null;
    document.documentElement.dataset.authenticationReady = 'true';
    const pendingAuthentication=authentication?.createPendingAuthenticationView?.() ?? null;
    if (pendingAuthentication) {
      pendingAuthentication.update?.();setPageHeading(t('customerAuth.pageTitle'),t('customerAuth.pageText'));
      appRoot.append(pendingAuthentication.element);return;
    }
    if (context.isAwaitingActivation?.()) {
      renderAwaitingActivation();
      return;
    }
    if (view === 'welcome') {
      void renderWelcome(revision);
      return;
    }
    if (view === 'employee' && employee) {
      void employee.renderRequest();
      return;
    }
    if (view === 'requests' && employee) {
      void employee.renderRequests();
      return;
    }
    if (view === 'manager' && context.isManager() && manager) {
      void manager.renderManager();
      return;
    }
    if (view === 'tenantAdmin' && context.canManageTenantUsers() && tenantAdmin) {
      tenantAdmin.render();
      return;
    }
    void renderWelcome(revision);
  }

  return {
    render,
    renderNavigation,
    setPageHeading,
    setView,
    openHelp,
    invalidatePendingRender,
    invalidateAuthorityProjection,
  };
}
