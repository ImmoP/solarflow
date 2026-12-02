// Imports and publishes both workflows, and loads the local LLM credential.
//
// Workflows carry stable ids, so re-running this updates them in place instead
// of creating duplicates.
import { execFileSync } from 'node:child_process';

const run = (args) =>
  execFileSync('docker', ['compose', 'exec', '-T', 'n8n', ...args], { encoding: 'utf8' });

const dockerCp = (local, remote) =>
  execFileSync('docker', ['cp', local, `solarflow-n8n:${remote}`], { encoding: 'utf8' });

// Copied into the container so this behaves the same on Windows and WSL.
dockerCp('workflows/site-report-to-erp.json', '/tmp/site-report-to-erp.json');
dockerCp('workflows/mock-erp.json', '/tmp/mock-erp.json');
dockerCp('credentials/local-llm.credential.json', '/tmp/local-llm.credential.json');

for (const f of ['site-report-to-erp', 'mock-erp']) {
  run(['n8n', 'import:workflow', `--input=/tmp/${f}.json`]);
  console.log(`imported ${f}`);
}
run(['n8n', 'import:credentials', '--input=/tmp/local-llm.credential.json']);
console.log('imported credential');

for (const line of run(['n8n', 'list:workflow']).split('\n')) {
  const [id, name] = line.split('|').map((s) => s.trim());
  if (!id || !name?.startsWith('SolarFlow')) continue;
  const out = run(['n8n', 'publish:workflow', `--id=${id}`]);
  const conflict = out.includes('conflict');
  console.log(`${conflict ? 'CONFLICT' : 'published'} ${name} (${id})`);
  if (conflict) {
    console.log('  a stale copy of this workflow is still published; run `docker compose down -v && npm run setup`');
  }
}
