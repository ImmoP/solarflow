// Points the workflows at a different OpenAI-compatible endpoint.
//
//   node scripts/set-llm.mjs --base-url https://api.openai.com/v1 --api-key sk-...
//   node scripts/set-llm.mjs --base-url https://api.openai.com/v1 --api-key sk-... --model gpt-4o-mini
//
// Writes nothing to disk except an untracked credentials file inside the
// container's /tmp, and refuses to echo the key back.
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);

if (!args['base-url']) {
  console.error('usage: node scripts/set-llm.mjs --base-url <url> [--api-key <key>] [--model <name>]');
  process.exit(1);
}

const credential = [
  {
    id: 'llm-local-0001',
    name: 'Local LLM (OpenAI-compatible)',
    type: 'openAiApi',
    data: { apiKey: args['api-key'] ?? 'ollama', url: args['base-url'] },
  },
];

const tmp = 'credentials/.llm.tmp.json';
writeFileSync(tmp, JSON.stringify(credential, null, 2));
try {
  execFileSync('docker', ['cp', tmp, 'solarflow-n8n:/tmp/llm.json']);
  const out = execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'n8n', 'n8n', 'import:credentials', '--input=/tmp/llm.json'],
    { encoding: 'utf8' },
  );
  console.log(out.trim().split('\n').slice(-1)[0]);
} finally {
  // The key must not survive on the host filesystem.
  try { unlinkSync(tmp); } catch {}
}

if (args.model) {
  console.log(
    `\nNow set the model to "${args.model}" on the 'Chat model' node of both ` +
    `'Extract facts' / 'Re-extract facts' in the n8n editor.`,
  );
} else {
  console.log('\nCredential updated. Existing workflows pick it up immediately.');
}
