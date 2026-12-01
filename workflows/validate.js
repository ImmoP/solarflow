const schema = $json.extracted || {};
const issues = [];

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const today = new Date().toISOString().slice(0, 10);

// Required scalars.
if (!isText(schema.siteId)) issues.push({ field: 'siteId', message: 'Site ID is missing.' });
if (!isDate(schema.reportDate)) {
  issues.push({ field: 'reportDate', message: 'Report date is missing or not YYYY-MM-DD.' });
} else if (schema.reportDate > today) {
  issues.push({ field: 'reportDate', message: 'Report date is in the future.' });
}

// Required lists.
const lists = {
  completedWork: 'completed work',
  installedComponents: 'installed components',
  outstandingWork: 'outstanding work',
  blockers: 'blockers',
  followUpActions: 'follow-up actions',
};
for (const [key, label] of Object.entries(lists)) {
  if (!Array.isArray(schema[key])) {
    issues.push({ field: key, message: 'The ' + label + ' list is missing.' });
    continue;
  }
  schema[key].forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') {
      issues.push({ field: key + '[' + i + ']', message: 'Entry is not an object.' });
      return;
    }
    // Each list names its human-readable field differently.
    const textKey = { followUpActions: 'action', installedComponents: 'type' }[key] || 'description';
    if (!isText(entry[textKey])) {
      issues.push({ field: key + '[' + i + ']', message: 'Entry has no ' + textKey + '.' });
    }
    if (key === 'installedComponents' && entry.quantity != null) {
      if (typeof entry.quantity !== 'number' || !(entry.quantity > 0)) {
        issues.push({ field: key + '[' + i + '].quantity', message: 'Quantity must be a positive number.' });
      }
    }
    if (key === 'followUpActions' && entry.dueDate != null && !isDate(entry.dueDate)) {
      issues.push({ field: key + '[' + i + '].dueDate', message: 'Due date is not YYYY-MM-DD.' });
    }
  });
}

// Facts the model could not determine must be resolved by a human, not guessed.
if (!Array.isArray(schema.ambiguities)) {
  issues.push({ field: 'ambiguities', message: 'Ambiguity list missing from extraction.' });
} else {
  for (const a of schema.ambiguities) issues.push({ field: 'ambiguities', message: 'Not stated: ' + a });
}

// A report that yielded no work items is not a report.
const nothingExtracted = !isText($json.report) ||
  ['completedWork', 'installedComponents', 'outstandingWork', 'followUpActions'].every(
    (k) => !Array.isArray(schema[k]) || schema[k].length === 0,
  );
if (nothingExtracted) {
  issues.push({ field: 'report', message: 'No work items could be extracted from the report.' });
}

// The model failing to answer is a review case, never a silent pass.
if ($json.extractionError) {
  issues.push({ field: 'extraction', message: 'Extraction failed: ' + $json.extractionError });
}

const valid = issues.length === 0;

const erp = valid ? {
  externalRef: 'SF-' + String(schema.siteId).trim(),
  siteId: String(schema.siteId).trim(),
  reportDate: schema.reportDate,
  submittedAt: new Date().toISOString(),
  source: 'solarflow-site-report',
  lineItems: [
    ...schema.completedWork.map((w) => ({ kind: 'completed', description: w.description, location: w.location ?? null })),
    ...schema.outstandingWork.map((w) => ({ kind: 'outstanding', description: w.description, location: w.location ?? null })),
  ],
  components: schema.installedComponents.map((c) => ({ type: c.type ?? null, quantity: c.quantity ?? null, location: c.location ?? null })),
  blockers: schema.blockers.map((b) => b.description),
  followUpActions: schema.followUpActions.map((a) => ({ action: a.action, owner: a.owner ?? null, dueDate: a.dueDate ?? null })),
} : null;

return [{ json: { valid, issues, erp, extracted: schema, reviewed: !!$json.reviewed } }];
