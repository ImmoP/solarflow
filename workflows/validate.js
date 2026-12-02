const schema = $json.extracted || {};
const issues = [];

const issue = (field, message, de) => issues.push({ field, message, de });
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const today = new Date().toISOString().slice(0, 10);

// A technical extraction failure is reported once, on its own. Checking the
// missing fields of an extraction that never happened only adds noise for the
// reviewer.
if ($json.extractionError) {
  return [{ json: {
    valid: false,
    failure: 'extraction',
    issues: [{
      field: 'extraction',
      message: 'Extraction failed: ' + $json.extractionError,
      de: 'Die automatische Auswertung des Berichts ist fehlgeschlagen. Bitte die Angaben ergänzen oder den Bericht ablehnen.',
    }],
    erp: null,
    extracted: schema,
    reviewed: !!$json.reviewed,
  } }];
}

// Required scalars.
if (!isText(schema.siteId)) issue('siteId', 'Site ID is missing.', 'Standortnummer fehlt.');
if (!isDate(schema.reportDate)) {
  issue('reportDate', 'Report date is missing or not YYYY-MM-DD.', 'Berichtsdatum fehlt oder ist nicht JJJJ-MM-TT.');
} else if (schema.reportDate > today) {
  issue('reportDate', 'Report date is in the future.', 'Berichtsdatum liegt in der Zukunft.');
}

// Required lists.
const lists = {
  completedWork: ['completed work', 'ausgeführte Arbeiten'],
  installedComponents: ['installed components', 'installierte Komponenten'],
  outstandingWork: ['outstanding work', 'offene Arbeiten'],
  blockers: ['blockers', 'Blockierungen'],
  followUpActions: ['follow-up actions', 'Folgeaufgaben'],
};
for (const [key, [label, deLabel]] of Object.entries(lists)) {
  if (!Array.isArray(schema[key])) {
    issue(key, 'The ' + label + ' list is missing.', 'Liste „' + deLabel + '“ fehlt in der Auswertung.');
    continue;
  }
  schema[key].forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') {
      issue(key + '[' + i + ']', 'Entry is not an object.', 'Eintrag ist kein Objekt.');
      return;
    }
    // Each list names its human-readable field differently.
    const textKey = { followUpActions: 'action', installedComponents: 'type' }[key] || 'description';
    if (!isText(entry[textKey])) {
      issue(key + '[' + i + ']', 'Entry has no ' + textKey + '.', 'Eintrag ohne „' + textKey + '“.');
    }
    if (key === 'installedComponents' && entry.quantity != null) {
      if (typeof entry.quantity !== 'number' || !(entry.quantity > 0)) {
        issue(key + '[' + i + '].quantity', 'Quantity must be a positive number.', 'Menge muss eine positive Zahl sein.');
      }
    }
    if (key === 'followUpActions' && entry.dueDate != null && !isDate(entry.dueDate)) {
      issue(key + '[' + i + '].dueDate', 'Due date is not YYYY-MM-DD.', 'Fälligkeitsdatum ist nicht JJJJ-MM-TT.');
    }
  });
}

// Facts the model could not determine must be resolved by a human, not guessed.
if (!Array.isArray(schema.ambiguities)) {
  issue('ambiguities', 'Ambiguity list missing from extraction.', 'Liste der Unklarheiten fehlt in der Auswertung.');
} else {
  for (const a of schema.ambiguities) issue('ambiguities', 'Not stated: ' + a, 'Nicht angegeben: ' + a);
}

// A component the report says was installed must appear in installedComponents.
// Observed with the local model: the inverter stayed in completedWork only.
const COMPONENT_WORDS = [
  ['inverter', /inverter|wechselrichter/i],
  ['panel', /panel|module|modul/i],
  ['battery', /batter|speicher/i],
  ['isolator', /isolator|trennschalter/i],
  ['microinverter', /microinverter|mikrowechselrichter/i],
  ['meter', /meter|zähler|zaehler/i],
];
const canonical = (text) => COMPONENT_WORDS.filter(([, re]) => re.test(text)).map(([key]) => key);
const installedTypes = new Set(
  (Array.isArray(schema.installedComponents) ? schema.installedComponents : [])
    .flatMap((c) => canonical(String(c?.type ?? '') + ' ' + String(c?.description ?? ''))),
);
for (const [i, w] of (Array.isArray(schema.completedWork) ? schema.completedWork : []).entries()) {
  const text = String(w?.description ?? '');
  if (!/install|montier|verbaut|angeschlossen/i.test(text)) continue;
  if (/\bnot\b|nicht|fehlt|offen/i.test(text)) continue;
  for (const kind of canonical(text)) {
    if (!installedTypes.has(kind)) {
      issue(
        'completedWork[' + i + ']',
        'Completed work names a ' + kind + ' but installedComponents does not list it.',
        'Die ausgeführten Arbeiten nennen „' + kind + '“, aber die installierten Komponenten enthalten sie nicht.',
      );
    }
  }
}

// A report that yielded no work items is not a report.
const nothingExtracted =
  ['completedWork', 'installedComponents', 'outstandingWork', 'followUpActions'].every(
    (k) => !Array.isArray(schema[k]) || schema[k].length === 0,
  );
if (nothingExtracted) {
  issue('report', 'No work items could be extracted from the report.', 'Aus dem Bericht konnten keine Arbeitspositionen ermittelt werden.');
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

return [{ json: {
  valid,
  failure: issues.length ? 'data' : null,
  issues,
  erp,
  extracted: schema,
  reviewed: !!$json.reviewed,
} }];
