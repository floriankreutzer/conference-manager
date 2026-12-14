import { formatDateTime, formatNumber, t } from '../core/i18n.js';
import { pavurelFunctionalIcon } from '../core/pavurel-functional-icon.js';
import { el } from '../core/ui.js';
import { createObservedResourceClock } from './observed-resource-clock.js';

// Both contexts consume the same normalized observation. An old observation is
// not a new outage, and the deployment environment says nothing about data profile.

const freshCards = new WeakMap();

// Retain the original deadline across route and language changes. Only the
// presentation may age here. A fresh observation requires another server read.
export function createRuntimeObservationTimers(windowRef) {
  const anchors = new WeakMap();
  const timers = new Set();
  function watchCard({ runtime, present }) {
    const { observedAt, maxAgeSeconds } = runtime.freshness;
    const timer = createObservedResourceClock({
      lifetimeOf: data => data.lifetime,
      setTimer: (callback, delay) => windowRef.setTimeout(callback, delay),
      clearTimer: id => windowRef.clearTimeout(id),
      monotonicNow: () => windowRef.performance.now(),
      onExpire: expire,
    });
    const clock = timer.capture();
    const observed = Date.parse(observedAt);
    // The server includes the exact last millisecond in the fresh window.
    const deadline = observed + maxAgeSeconds * 1000 + 1;
    if (!Number.isSafeInteger(deadline) || observed > clock.wall) {
      present('unknown');
      return;
    }
    const anchor = anchors.get(runtime) ?? { clock, expired: false };
    anchors.set(runtime, anchor);
    function expire() {
      anchor.expired = true;
      present('stale');
    }
    const lifetime = Math.max(0, deadline - anchor.clock.wall);
    if (anchor.expired || !timer.retain({ data: { lifetime } }, anchor.clock)) expire();
    else timers.add(timer);
  }
  return Object.freeze({
    watch(root) {
      for (const card of root.querySelectorAll('[data-runtime-observation="fresh"]')) {
        const entry = freshCards.get(card);
        if (entry) watchCard(entry);
      }
    },
    check() { for (const timer of timers) timer.check(); },
    clear() {
      for (const timer of timers) timer.forget();
      timers.clear();
    },
  });
}

export function renderRuntimeObservation(runtime, { headingLevel = 'h3', historyBadge = null } = {}) {
  const row=(key,value)=>el('div',{},[el('dt',{ text: t(key) }),el('dd',{},[value])]);
  const badge=(value)=>el('span',{ className: 'platform-admin-status',text: t(`platformAdmin.state.${value}`),
    dataset: { state: value,tone: ['ready','fresh'].includes(value) ? 'positive' : ['not_ready','mismatch'].includes(value) ? 'critical' : 'neutral' } });
  const technical=el('details',{ className: 'platform-admin-runtime-details' },[
    el('summary',{ text: t('platformAdmin.runtime.technicalDetails') }),
    el('dl',{ className: 'platform-admin-definition-list' },[
      row('platformAdmin.runtime.frontendVersion',runtime.components.frontend.version || t('common.unknown')),
      row('platformAdmin.runtime.apiVersion',runtime.components.api.version || t('common.unknown')),
      row('platformAdmin.runtime.schemaVersion',runtime.databaseSchema.currentVersion===null ? t('common.unknown') : formatNumber(runtime.databaseSchema.currentVersion)),
    ]),
    ...(runtime.reasonCodes.length ? [el('h4',{ text: t('platformAdmin.runtime.reasons') }),
      el('ul',{ className: 'platform-admin-detail-list' },runtime.reasonCodes.map(reason=>el('li',{},[el('code',{ text: reason })])))] : []),
  ]);
  const overall = badge(runtime.overallState);
  const freshness = badge(runtime.freshness.state);
  const note = el('p',{ className: 'platform-admin-data-note',text: t(`platformAdmin.runtime.observation.${runtime.freshness.state}`) });
  const card = el('article',{ className: 'card platform-admin-record',dataset: { runtimeObservation: runtime.freshness.state } },[
    el('div',{ className: 'platform-admin-record-heading' },[
      el(headingLevel,{ className: 'pavurel-icon-label' }, [pavurelFunctionalIcon('system'), el('span', {
        text: t('platformAdmin.runtime.observationTitle',{ reference: runtime.deployment.reference || t('common.unknown') }) })]),overall,
    ]),
    el('p',{ text: t('platformAdmin.runtime.service') }),
    el('p',{ text: t('platformAdmin.runtime.relevance') }),
    el('dl',{ className: 'platform-admin-definition-list' },[
      row('platformAdmin.runtime.environment',t(`platformAdmin.runtime.environment.${runtime.environment}`)),
      row('platformAdmin.runtime.freshness',freshness),
      row('platformAdmin.runtime.observedAt',runtime.freshness.observedAt
        ? el('time',{ text: formatDateTime(runtime.freshness.observedAt),attrs: { datetime: runtime.freshness.observedAt } }) : t('common.unknown')),
      row('platformAdmin.runtime.maxAge',t('platformAdmin.runtime.ageSeconds',{ count: formatNumber(runtime.freshness.maxAgeSeconds) })),
    ]),
    note,
    el('footer', { className: 'platform-admin-card-footer' }, [
      technical,el('p',{ className: 'platform-admin-data-note',text: t('platformAdmin.runtime.dataNote') }),
    ]),
  ]);
  if (runtime.freshness.state === 'fresh') freshCards.set(card, {
    runtime,
    present(state) {
      // Update only the labels. Keep native details, focus and server evidence.
      card.dataset.runtimeObservation = state;
      const label = t(`platformAdmin.state.${state}`);
      if (historyBadge) historyBadge.textContent = label;
      for (const target of [freshness, overall]) {
        if (target === overall && ['not_ready','mismatch'].includes(runtime.overallState)) continue;
        target.dataset.state = state;
        target.dataset.tone = 'neutral';
        target.textContent = label;
      }
      note.textContent = t(`platformAdmin.runtime.observation.${state}`);
    },
  });
  return card;
}

export function renderRuntimeHistory(entries) {
  return el('ul', { className: 'platform-admin-runtime-history-list' }, entries.map(runtime => {
    const historyBadge = el('span', { className: 'platform-admin-status', text: t(`platformAdmin.state.${runtime.freshness.state}`) });
    return el('li', {}, [
      el('details', { className: 'platform-admin-runtime-history-entry' }, [
        el('summary', {}, [
          el('span', { text: runtime.deployment.reference || t('common.unknown') }),
          el('span', { className: 'platform-admin-data-note', text: runtime.freshness.observedAt
            ? formatDateTime(runtime.freshness.observedAt) : t('common.unknown') }),
          historyBadge,
        ]),
        renderRuntimeObservation(runtime, { historyBadge }),
      ]),
    ]);
  }));
}
