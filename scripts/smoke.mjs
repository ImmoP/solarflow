// End-to-end smoke test against the running stack.
//
// Walks every fixture through the real workflow, follows the review form when
// one is returned, and asserts the outcome. Needs Docker + the stack up:
//   docker compose up -d && node scripts/import.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const BASE = process.env.N8N_BASE ?? 'http://localhost:5678';
const results = [];

// Local inference can take minutes on the first call; wait instead of failing.
const TIMEOUT_S = Number(process.env.SMOKE_TIMEOUT_S ?? 300);

// curl, not fetch: local inference legitimately takes minutes, and Node's
// built-in fetch gives up on response headers after 300s.
const postJSON = (url, body) =>
  execFileSync(
    'curl',
    ['-sS', '--max-time', String(TIMEOUT_S), '-X', 'POST', url,
     '-H', 'Content-Type: application/json', '-d', JSON.stringify(body),
     '-w', '\n%{http_code}'],
    { encoding: 'utf8' },
  );

const post = async (url, body) => {
  const raw = postJSON(url, body);
  const nl = raw.lastIndexOf('\n');
  const status = Number(raw.slice(nl + 1).trim()) || 0;
  let json = {};
  try { json = JSON.parse(raw.slice(0, nl)); } catch {}
  return { status, json: async () => json };
};

// The review form posts positionally (field-0, field-1, ...) in the order the
// workflow declares them: decision, corrected_report, reviewer_note.
const submitReview = (reviewUrl, review) => {
  // curl again: the form is resumed by an LLM re-extraction, which can exceed
  // Node's 300s header timeout.
  const args = ['-sS', '--max-time', String(TIMEOUT_S), '-X', 'POST', reviewUrl,
    '-F', `field-0=${review.decision}`,
    '-F', `field-1=${review.corrected_report ?? ''}`,
    '-F', `field-2=${review.reviewer_note ?? ''}`];
  const text = execFileSync('curl', args, { encoding: 'utf8' });
  return { status: 200, text };
};

const record = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

for (const file of readdirSync('test-data').filter((f) => f.endsWith('.json')).sort()) {
  const fx = JSON.parse(readFileSync(`test-data/${file}`, 'utf8'));
  console.log(`\n=== ${file}: ${fx.name}`);

  let res;
  try {
    res = await post(`${BASE}/webhook/site-report`, { report: fx.report });
  } catch (e) {
    record(file, false, `could not reach ${BASE}: ${e.message}`);
    continue;
  }

  const body = await res.json().catch(() => ({}));

  if (fx.expect === 'submitted') {
    const pass =
      res.status === 201 &&
      body.status === 'submitted' &&
      typeof body.receipt?.erpId === 'string' &&
      body.erp?.siteId;
    record(file, pass, `HTTP ${res.status} ${body.status ?? ''} ${body.receipt?.erpId ?? ''}`);
    if (body.status === 'erp_error') console.log('   ERP error:', JSON.stringify(body.error));
    continue;
  }

  if (fx.expect === 'needs_review') {
    // A review routed purely because extraction failed would also "pass" above,
    // so require that the report was actually understood.
    const understood = !body.issues?.some((i) => i.field === 'extraction' || i.field === 'report');
    const pass =
      res.status === 202 &&
      body.status === 'needs_review' &&
      typeof body.reviewUrl === 'string' &&
      Array.isArray(body.issues) &&
      body.issues.length > 0 &&
      understood;
    record(file, pass, `HTTP ${res.status} ${body.status ?? ''} (${body.issues?.length ?? 0} issues)${understood ? '' : ' — extraction failed'}`);
    // The execution must actually be resumable, not just return a link.
    if (body.reviewUrl) {
      const submit = await submitReview(body.reviewUrl, { decision: 'reject', reviewer_note: 'smoke' });
      record(`${file} (form resumable)`, submit.status === 200, `form HTTP ${submit.status}`);
    }
    continue;
  }

  if (fx.expect === 'needs_review_then_submitted') {
    const got202 = res.status === 202 && body.status === 'needs_review' && body.reviewUrl;
    record(`${file} (first pass)`, !!got202, `HTTP ${res.status} ${body.status ?? ''}`);
    if (!got202) continue;
    const submit = await submitReview(body.reviewUrl, fx.review);
    const submitted = submit.status === 200 && submit.text.includes('Submitted to ERP');
    record(
      `${file} (correction accepted)`,
      submitted,
      `form HTTP ${submit.status}${submitted ? '' : ' — page did not confirm submission'}`,
    );
    continue;
  }

  if (fx.expect === 'rejected') {
    const got202 = res.status === 202 && body.status === 'needs_review' && body.reviewUrl;
    record(`${file} (first pass)`, !!got202, `HTTP ${res.status} ${body.status ?? ''}`);
    if (!got202) continue;
    const submit = await submitReview(body.reviewUrl, fx.review);
    const rejected = submit.status === 200 && submit.text.includes('Report rejected');
    record(`${file} (rejection honoured)`, rejected, `form HTTP ${submit.status}`);
    continue;
  }

  record(file, false, `unknown expectation ${fx.expect}`);
}

// The mock ERP must reject payloads that break the documented contract.
try {
  const res = await post(`${BASE}/webhook/erp/projects`, { siteId: 'X' });
  record('mock ERP rejects invalid payload', res.status === 422, `HTTP ${res.status}`);
} catch (e) {
  record('mock ERP rejects invalid payload', false, e.message);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('failures:');
  for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
  process.exit(1);
}
