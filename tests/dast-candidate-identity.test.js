import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readPolicyRows, readSummaryPolicyRows, exactUrlUnionPattern, validateZapReport } from '../scripts/validate-zap-report.mjs';
import { generateZapAutomationPlan } from '../scripts/generate-zap-plan.mjs';

const dast = readFileSync(new URL('../.github/workflows/dast.yml', import.meta.url), 'utf8');
const hosted = readFileSync(new URL('../.github/workflows/hosted-demo-acceptance.yml', import.meta.url), 'utf8');

function pin(workflow, key) {
  const match = workflow.match(new RegExp(`^  ${key}: ([0-9a-f]{40})$`, 'm'));
  assert.ok(match, `${key} must pin a complete commit`);
  return match[1];
}

test('live DAST checks its exact deployed pair while manual Hosted acceptance binds the reviewed candidate', () => {
  assert.equal(pin(dast, 'EXPECTED_FRONTEND_REF'), '6cd2f7f8e24acefe09f19278361c83b1c5e5f06d');
  assert.equal(pin(hosted, 'EXPECTED_FRONTEND_REF'), '5d5102b4f9842ec704ff26441ebe96719324ddb0');
  assert.equal(pin(dast, 'EXPECTED_RUNTIME_REF'), '2ba58f513f32b726eb06802958849762dd90e0b5');
  assert.equal(pin(hosted, 'EXPECTED_RUNTIME_REF'), '566402fd098c298ff09ec3230ddd0b55d4ea91f6');
  for (const historicalRef of ['5e4f80cd7712c5010bc755d14b97f68ec27805ab',
    '55a447f7a72a30b0bdee7cc8e026acce54cd9bf5',
    'b302f5291b203410c78edfc91b71be3446382f73',
    '78886582e79896d23519ddcb7c2a0d9b1cbea859',
    '326a8b6c5108a4c3aa790a735a9a1701017ca2ab',
    'd190e9b8e2f6f592347b99cf637518b235420a53', '102ef9d57cd3fff20ac2805ba71982373740aefe',
    '513bb387982919a6afa051ee50410d8370dee01f',
    'e8ecbcb8c09755caaf85dfe1ca01c02340d67b9e', '9479e2a0fef945f00cf43b3e6a4d9a95ca2c7d87',
    '1378c1ae4891fb6a0e9507eb8489a6a82126007a']) {
    assert.ok(!dast.includes(historicalRef));
  }
  const identityStep = dast.indexOf('- name: Verify live candidate identity before DAST');
  const scanStep = dast.indexOf('- name: Run uncapped ZAP passive baseline');
  assert.ok(identityStep > 0 && scanStep > identityStep);
  const finalIdentityStep = dast.indexOf('- name: Verify live candidate identity after DAST');
  assert.ok(finalIdentityStep > scanStep);
  for (const step of [dast.slice(identityStep, dast.indexOf('\n      - name:', identityStep)),
    dast.slice(finalIdentityStep, dast.indexOf('\n      - name:', finalIdentityStep))]) {
    assert.match(step, /if: .*matrix.surface != 'static-launchpad'/);
    assert.match(step, /DAST_OPERATIONS_REQUIRED: '1'/);
    assert.match(step, /DAST_OPERATIONS_PASSWORD: \$\{\{ secrets.DAST_OPERATIONS_PASSWORD \}\}/);
    assert.match(step, /run: node scripts\/verify-hosted-demo-deployment.mjs/);
  }
  assert.match(dast, /pull_request:[\s\S]*?- \.github\/workflows\/hosted-demo-acceptance\.yml[\s\S]*?push:/);
  assert.match(dast, /push:[\s\S]*?- \.github\/workflows\/hosted-demo-acceptance\.yml[\s\S]*?schedule:/);
});

test('reviewed website CSP observation stays scoped to the authority-free launchpad', () => {
  const rows = readPolicyRows(readFileSync(new URL('../.zap/static-launchpad.tsv', import.meta.url), 'utf8'));
  const summary = readSummaryPolicyRows(readFileSync(new URL('../.zap/static-launchpad-summary.tsv', import.meta.url), 'utf8'));
  const risks = JSON.parse(readFileSync(new URL('../.zap/reviewed-alert-risks.json', import.meta.url), 'utf8'));
  const csp = rows.filter((row) => row.alertRef === '10038-1');
  assert.deepEqual(csp.map((row) => row.url), ['https://floriankreutzer.github.io/conference-manager-website/en/demo/']);
  assert.equal(risks.surfaces['static-launchpad'].maxRiskByAlertRef['10038-1'], 2);
  assert.equal(summary.find((row) => row.pluginId === '10038')?.pattern, exactUrlUnionPattern(csp.map((row) => row.url)));
  for (const surface of ['customer-demo', 'platform-demo']) {
    assert.equal(risks.surfaces[surface].maxRiskByAlertRef['10038-1'], undefined);
  }
});

test('authenticated non-storable observation remains exact-origin, exact-evidence and risk zero', () => {
  const target = 'https://conference-manager-ops-demo.onrender.com/';
  const policyRows = readPolicyRows(readFileSync('.zap/platform-demo.tsv', 'utf8'));
  const summaryPolicyRows = readSummaryPolicyRows(readFileSync('.zap/platform-demo-summary.tsv', 'utf8'));
  const riskPolicy = JSON.parse(readFileSync('.zap/reviewed-alert-risks.json', 'utf8'));
  const urls = policyRows.filter(row => row.alertRef === '10049-1').map(row => row.url);
  assert.equal(urls.length, 11);
  assert.equal(riskPolicy.surfaces['platform-demo'].maxRiskByAlertRef['10049-1'], 0);
  assert.equal(riskPolicy.surfaces['customer-demo'].maxRiskByAlertRef['10049-1'], 0);
  const check = (alert = {}, instance = {}) => validateZapReport({
    target, surface: 'platform-demo', policyRows, summaryPolicyRows, riskPolicy,
    automationPlan: generateZapAutomationPlan({ target, summaryPolicyRows }),
    addonManifest: 'Beta\tpscanrulesBeta\tv1.0.0\tbeta\tRules\nAlpha\tpscanrulesAlpha\tv1.0.0\talpha\tRules',
    report: { site: [{ '@name': target.slice(0, -1), '@host': new URL(target).hostname,
      '@port': '443', '@ssl': 'true', alerts: [{ alertRef: '10049-1', pluginid: '10049',
        riskcode: '0', confidence: '2', ...alert, instances: [{ uri: target, method: 'GET',
          evidence: 'authorization:', param: '', attack: '', ...instance }] }] }] },
  });
  for (const uri of [target, `${target}robots.txt`, `${target}sitemap.xml`]) {
    assert.doesNotThrow(() => check({}, { uri }));
  }
  for (const uri of urls) assert.doesNotThrow(() => check({}, { uri, evidence: 'no-store' }));
  for (const uri of urls.filter(uri => ![target, `${target}robots.txt`, `${target}sitemap.xml`].includes(uri))) {
    assert.throws(() => check({}, { uri, evidence: 'authorization:' }));
  }
  for (const uri of [`${target}api/v1/platform/session`, `${target}?query=1`,
    target.replace('-ops-demo', '-demo'), `${target.slice(0, -1)}.evil.test/`]) {
    assert.throws(() => check({}, { uri }));
  }
  assert.throws(() => check({ riskcode: '1' }), /exceeds its reviewed risk/);
  assert.throws(() => check({ alertRef: '10049-9' }), /Unreviewed/);
  for (const instance of [{ method: 'POST' }, { evidence: 'private' }, { param: 'x' }, { attack: 'x' }]) {
    assert.throws(() => check({}, instance));
  }
});

for (const surface of ['customer-demo', 'platform-demo']) {
  test(`${surface} no-store evidence rejects changed risk, URL, method and evidence`, () => {
    const riskPolicy = JSON.parse(readFileSync('.zap/reviewed-alert-risks.json', 'utf8'));
    const target = `${riskPolicy.surfaces[surface].origin}/`;
    const policyRows = readPolicyRows(readFileSync(`.zap/${surface}.tsv`, 'utf8'));
    const summaryPolicyRows = readSummaryPolicyRows(readFileSync(`.zap/${surface}-summary.tsv`, 'utf8'));
    const urls = policyRows.filter(row => row.alertRef === '10049-1').map(row => row.url);
    assert.equal(urls.length, surface === 'customer-demo' ? 13 : 11);
    const check = (uri, instance = {}, alert = {}) => validateZapReport({
      target, surface, policyRows, summaryPolicyRows, riskPolicy,
      automationPlan: generateZapAutomationPlan({ target, summaryPolicyRows }),
      addonManifest: 'Beta\tpscanrulesBeta\tv1.0.0\tbeta\tRules\nAlpha\tpscanrulesAlpha\tv1.0.0\talpha\tRules',
      report: { site: [{ '@name': target.slice(0, -1), '@host': new URL(target).hostname,
        '@port': '443', '@ssl': 'true', alerts: [{ alertRef: '10049-1', pluginid: '10049',
          riskcode: '0', confidence: '2', ...alert, instances: [{ uri, method: 'GET',
            evidence: 'no-store', param: '', attack: '', ...instance }] }] }] },
    });
    for (const uri of urls) {
      assert.doesNotThrow(() => check(uri));
      for (const instance of [{ method: 'POST' }, { evidence: 'private' },
        { evidence: 'no-store, public' }, { param: 'x' }, { attack: 'x' }]) {
        assert.throws(() => check(uri, instance));
      }
      assert.throws(() => check(uri, {}, { riskcode: '1' }), /exceeds its reviewed risk/);
      assert.throws(() => check(`${uri}${uri.includes('?') ? '&' : '?'}unexpected=1`));
    }
    for (const uri of [`${target}api/v1/session`, `${target}unreviewed.css`,
      target.replace('.onrender.com', '.evil.test')]) assert.throws(() => check(uri));
    if (surface === 'customer-demo') {
      for (const uri of urls) assert.throws(() => check(uri, { evidence: 'authorization:' }));
    }
    assert.throws(() => check(target, {}, { alertRef: '90004-2', pluginid: '90004' }), /Unreviewed/);
  });
}
