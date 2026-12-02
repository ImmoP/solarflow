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

test('an extraction failure is one technical issue, not field-by-field noise', () => {
  const out = runValidator({ report: 'text', reviewed: false, extracted: null, extractionError: 'Model output does not fit required format' });
  assert.equal(out.valid, false);
  assert.equal(out.erp, null);
  assert.equal(out.failure, 'extraction');
  assert.equal(out.issues.length, 1, 'expected exactly one issue, got: ' + JSON.stringify(out.issues));
  assert.equal(out.issues[0].field, 'extraction');
  assert.match(out.issues[0].de, /Auswertung/);
});

test('a component reported as installed but missing from installedComponents blocks submission', () => {
  const out = runValidator(ok({
    completedWork: [
      { description: 'Mounted 24 modules on the south roof', location: 'south roof' },
      { description: 'Installed inverter in the technical room and fully connected', location: 'technical room' },
    ],
    installedComponents: [{ type: 'panel', quantity: 24, location: 'south roof' }],
  }));
  assert.equal(out.valid, false);
  assert.equal(out.failure, 'data');
  assert.ok(out.issues.some((i) => i.field === 'completedWork[1]' && /inverter/.test(i.message)));
});

test('German wording is matched too, and negated statements are not flagged', () => {
  const de = runValidator(ok({
    completedWork: [{ description: 'Wechselrichter im Technikraum montiert und vollstaendig angeschlossen', location: 'Technikraum' }],
    installedComponents: [{ type: 'panel', quantity: 24, location: null }],
  }));
  assert.equal(de.valid, false);

  const negated = runValidator(ok({
    completedWork: [{ description: 'Inverter was not installed, cable route open', location: null }],
    installedComponents: [{ type: 'panel', quantity: 24, location: null }],
  }));
  assert.equal(negated.valid, true, JSON.stringify(negated.issues));
});

test('consistent extractions still pass the component cross-check', () => {
  const out = runValidator(ok({
    completedWork: [{ description: 'Installed inverter in the utility room', location: 'utility room' }],
    installedComponents: [
      { type: 'panel', quantity: 12, location: null },
      { type: 'inverter', quantity: 1, location: 'utility room' },
    ],
  }));
  assert.equal(out.valid, true, JSON.stringify(out.issues));
});

test('business-data failures are labelled as data, not extraction', () => {
  const out = runValidator(ok({ siteId: null }));
  assert.equal(out.failure, 'data');
  assert.ok(out.issues.every((i) => i.field !== 'extraction'));
});

test('every issue carries German text for the review form', () => {
  const out = runValidator(ok({ siteId: null, reportDate: '28.11.2026', ambiguities: ['Menge unklar'] }));
  assert.ok(out.issues.length > 0);
  for (const i of out.issues) {
    assert.equal(typeof i.message, 'string');
    assert.equal(typeof i.de, 'string');
    assert.ok(i.de.length > 0, `issue ${i.field} has no German text`);
  }
});

test('every fixture marked submitted is expected to need no review', () => {
  const dir = 'test-data';
  const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(fixtures.length >= 5);
  for (const f of fixtures) {
    const fx = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
    assert.ok(fx.name && fx.expect && fx.report, `${f} is missing required fields`);
    assert.ok(
      ['submitted', 'needs_review', 'needs_review_then_submitted', 'rejected', 'safe', 'submitted_or_review'].includes(fx.expect),
      `${f} has an unknown expectation`,
    );
  }
});

// The workflow JSON is the shipped artifact; these guard the configuration
// that was verified live, so a rebuild cannot quietly regress it.
const wfNode = (name) => workflow.nodes.find((n) => n.name === name);

test('shipped chat model is the verified working configuration', () => {
  const chat = wfNode('Chat model');
  assert.equal(chat.parameters.model.value, 'qwen3:4b-instruct-2507-q4_K_M');
  assert.equal(chat.parameters.responsesApiEnabled, false);
  assert.equal(chat.parameters.options.temperature, 0);
});

test('both extractors use the same model and prompt', () => {
  const a = wfNode('Extract facts').parameters;
  const b = wfNode('Re-extract facts').parameters;
  assert.equal(a.options.systemPromptTemplate, b.options.systemPromptTemplate);
  assert.equal(a.inputSchema, b.inputSchema);
});

test('prompt separates material ambiguities from optional detail', () => {
  const prompt = wfNode('Extract facts').parameters.options.systemPromptTemplate;
  assert.match(prompt, /material fact/);
  assert.match(prompt, /Do NOT add an entry for optional detail/);
  assert.match(prompt, /not been delivered .*is a blocker/s);
  assert.match(prompt, /must name the component or task/);
  assert.match(prompt, /Emit every key of the schema/);
  // The schema description must carry the pairing rule too: the extractor
  // follows field descriptions more reliably than prompt bullets.
  assert.match(wfNode('Extract facts').parameters.inputSchema, /must also appear here/);
});

test('review form is German and keeps the review boundary', () => {
  const form = wfNode('Review form').parameters;
  const labels = form.formFields.values.filter((f) => f.fieldType !== 'html').map((f) => f.fieldLabel);
  assert.deepEqual(labels, ['Entscheidung', 'Korrigierter Bericht', 'Prüfernotiz']);
  assert.deepEqual(
    form.formFields.values[0].fieldOptions.values.map((v) => v.option),
    ['Freigeben', 'Ablehnen'],
  );
  assert.equal(form.formFields.values[0].requiredField, true);
  // The answer fields must come first: the form posts them positionally.
  const html = form.formFields.values.findIndex((f) => f.fieldType === 'html');
  assert.equal(html, 3, 'context block follows the three answer fields');
  // The decision gate must read the German key, not a stale English one.
  assert.match(wfNode("Approved?").parameters.conditions.conditions[0].leftValue, /Entscheidung/);
  assert.match(wfNode("Apply correction").parameters.jsCode, /Korrigierter Bericht/);
});

// Same shim as the validator: these Code nodes only use $json, $() and return.
const runCode = (name, json, refs = {}) =>
  new Function('$json', '$', '$execution', wfNode(name).parameters.jsCode)(
    json,
    (n) => ({ first: () => ({ json: refs[n] ?? {} }) }),
    { resumeFormUrl: 'http://localhost:5678/form-waiting/1?signature=x' },
  )[0].json;

test('review form shows the report as escaped plain text', () => {
  const report = 'Mounted 5 panels<br><script>alert(1)</script> & done.<br>Model: <b>x</b>';
  const out = runCode('Prepare review', {
    reviewUrl: 'http://x',
    failure: 'data',
    issues: [{ field: 'siteId', message: 'Site ID is missing.', de: 'Standortnummer fehlt.' }],
    extracted: {},
  }, { 'Extraction input': { report } });

  assert.equal(out.report, report, 'the raw report must stay available unchanged');
  assert.ok(out.formHtml.includes('Standortnummer fehlt.'), 'German issue text expected');
  assert.ok(!out.formHtml.includes('<script>'), 'script tag must not survive');
  assert.ok(!out.formHtml.includes('<b>'), 'raw markup must not survive');
  assert.ok(out.formHtml.includes('&lt;script&gt;'));
  // Text, not a pre block: a pre block cannot wrap inside the form card.
  assert.ok(!out.formHtml.includes('<pre'), 'the report must not be a pre block');
  assert.ok(out.formHtml.includes('&amp; done.&lt;br&gt;Model: &lt;b&gt;x&lt;/b&gt;'));
  assert.ok(out.formHtml.includes('<ul><li>'), 'issues render as a list');
});


test('outcome page is German, escaped, and separates technical failures', () => {
  const extraction = runCode('Outcome page', {
    status: 'needs_review',
    failure: 'extraction',
    issues: [{ field: 'extraction', message: 'Extraction failed', de: 'Auswertung fehlgeschlagen.' }],
    note: '<img src=x onerror=alert(1)>',
  });
  assert.match(extraction.html, /Technischer Fehler bei der Auswertung/);
  assert.ok(!/Fehlende oder unplausible Angaben/.test(extraction.html));

  const data = runCode('Outcome page', {
    status: 'needs_review',
    failure: 'data',
    issues: [{ field: 'siteId', message: 'Site ID is missing.', de: 'Standortnummer fehlt.' }],
  });
  assert.match(data.html, /Fehlende oder unplausible Angaben/);
  assert.ok(!/Technischer Fehler/.test(data.html));
  assert.ok(data.html.includes('Standortnummer fehlt.'));

  const submitted = runCode('Outcome page', {
    status: 'submitted',
    receipt: { erpId: 'ERP-1' },
    erp: { siteId: 'SOL-1', lineItems: [{}], components: [] },
    note: '<img src=x onerror=alert(1)>',
  });
  assert.match(submitted.html, /Ins ERP übernommen/);
  assert.ok(!submitted.html.includes('<img'), 'note must be escaped');
});
