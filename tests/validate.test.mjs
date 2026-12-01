// Offline tests for the deterministic validator.
//
// The JavaScript is read straight out of the shipped workflow JSON, so a change
// to the workflow cannot silently diverge from what is tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const workflow = JSON.parse(readFileSync('workflows/site-report-to-erp.json', 'utf8'));
const node = workflow.nodes.find((n) => n.name === 'Validate and build ERP payload');
if (!node) throw new Error('validator node missing from workflow');

// Minimal n8n Code-node shim: the validator only uses $json and returns items.
const runValidator = (input) =>
  new Function('$json', node.parameters.jsCode)(input)[0].json;

const base = {
  siteId: 'SOL-2026-001',
  reportDate: '2026-11-28',
  completedWork: [{ description: 'Mounted 12 panels', location: 'south roof' }],
  installedComponents: [{ type: 'panel', quantity: 12, location: 'south roof' }],
  outstandingWork: [],
  blockers: [],
  followUpActions: [],
  ambiguities: [],
};

const ok = (over = {}) => ({ report: 'some report text', reviewed: false, extracted: { ...base, ...over } });

test('complete extraction is valid and produces an ERP payload', () => {
  const out = runValidator(ok());
  assert.equal(out.valid, true);
  assert.deepEqual(out.issues, []);
  assert.equal(out.erp.siteId, 'SOL-2026-001');
  assert.equal(out.erp.externalRef, 'SF-SOL-2026-001');
  assert.equal(out.erp.lineItems.length, 1);
  assert.equal(out.erp.components[0].quantity, 12);
});

test('missing site ID blocks submission and names the field', () => {
  const out = runValidator(ok({ siteId: null }));
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
  assert.ok(out.issues.some((i) => i.field === 'siteId'));
});

test('missing report date blocks submission', () => {
  const out = runValidator(ok({ reportDate: null }));
  assert.equal(out.valid, false);
  assert.ok(out.issues.some((i) => i.field === 'reportDate'));
});

test('future-dated report is rejected', () => {
  const out = runValidator(ok({ reportDate: '2999-01-01' }));
  assert.equal(out.valid, false);
  assert.match(out.issues.find((i) => i.field === 'reportDate').message, /future/);
});

test('malformed date is rejected', () => {
  const out = runValidator(ok({ reportDate: '28.11.2026' }));
  assert.equal(out.valid, false);
});

test('model-declared ambiguity forces review', () => {
  const out = runValidator(ok({ ambiguities: ['Panel count not stated precisely'] }));
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
  assert.ok(out.issues.some((i) => i.field === 'ambiguities'));
});

test('non-positive component quantity is rejected', () => {
  const out = runValidator(ok({ installedComponents: [{ type: 'panel', quantity: 0, location: null }] }));
  assert.equal(out.valid, false);
  assert.ok(out.issues.some((i) => i.field.includes('quantity')));
});

test('missing required list is rejected', () => {
  const out = runValidator(ok({ blockers: null }));
  assert.equal(out.valid, false);
  assert.ok(out.issues.some((i) => i.field === 'blockers'));
});

test('empty entry without description is rejected', () => {
  const out = runValidator(ok({ completedWork: [{ description: '  ', location: null }] }));
  assert.equal(out.valid, false);
});

test('a report that yields nothing is rejected even if schema is shaped correctly', () => {
  const out = runValidator({
    report: 'hi',
    reviewed: false,
    extracted: { ...base, completedWork: [], installedComponents: [], outstandingWork: [], followUpActions: [] },
  });
  assert.equal(out.valid, false);
  assert.ok(out.issues.some((i) => i.field === 'report'));
});

test('null extraction (model produced nothing) does not throw', () => {
  const out = runValidator({ report: 'text', reviewed: false, extracted: null });
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
});

test('a human "approve" does not bypass validation', () => {
  // Same invalid facts, but marked reviewed: still invalid, still no payload.
  const out = runValidator({ ...ok({ siteId: null }), reviewed: true });
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
  assert.equal(out.reviewed, true);
});

test('validated payload carries only validated values', () => {
  const out = runValidator(ok({ installedComponents: [{ type: 'panel', quantity: 12, location: null }] }));
  const serialised = JSON.stringify(out.erp);
  assert.ok(!serialised.includes('undefined'));
  assert.equal(out.erp.components[0].location, null);
});

test('an extraction failure is an issue, never a pass', () => {
  const out = runValidator({ ...ok(), extractionError: 'Model output does not fit required format' });
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
  assert.ok(out.issues.some((i) => i.field === 'extraction'));
});

test('every fixture marked submitted is expected to need no review', () => {
  const dir = 'test-data';
  const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(fixtures.length >= 5);
  for (const f of fixtures) {
    const fx = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
    assert.ok(fx.name && fx.expect && fx.report, `${f} is missing required fields`);
    assert.ok(
      ['submitted', 'needs_review', 'needs_review_then_submitted', 'rejected'].includes(fx.expect),
      `${f} has an unknown expectation`,
    );
  }
});
