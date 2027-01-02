// Notices when the forward tests stand still and reports it as a GitHub issue,
// which GitHub mails to the assignee. Run by .github/workflows/forward-alarm.yml.
// It runs outside Cloudflare on purpose: a dead worker can't report itself.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HEALTH = 'https://sierra-command-worker.vinhehemar.workers.dev/health';
const MARKETS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
// A bar is normally evaluated within minutes; an hour means four were missed.
const MAX_AGE_MIN = 60;
export const TITLE = 'Alarm: Forward-Tests stehen still';

const berlin = (ms) => new Date(ms).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });

/** One sentence per problem; empty = all markets are being evaluated. */
export function findProblems(health, now = Date.now()) {
  if (!health?.forward_tests) return ['Der Server meldet keinen Stand der Forward-Tests (Datenbank nicht erreichbar?).'];
  return MARKETS.flatMap((market) => {
    const value = health.forward_tests[market];
    const at = value ? Date.parse(`${value.replace(' ', 'T')}Z`) : NaN;
    if (Number.isNaN(at)) return [`${market}: noch nie ausgewertet.`];
    return now - at > MAX_AGE_MIN * 60_000 ? [`${market}: letzte ausgewertete Kerze ${berlin(at)} Uhr.`] : [];
  });
}

/** What to do with the alarm issue. */
export function decide(problems, openIssue) {
  if (problems.length > 0) return openIssue ? 'keep' : 'open';
  return openIssue ? 'close' : 'none';
}

async function loadProblems() {
  let reason;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 20_000));
    try {
      const res = await fetch(HEALTH, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) return findProblems(await res.json());
      reason = `HTTP ${res.status}`;
    } catch (err) {
      reason = err.message;
    }
  }
  return [`Der Server antwortet nicht (${reason}).`];
}

function api(...args) {
  return JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8' }));
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const problems = process.env.TEST_ALARM === 'true' ? ['Das ist nur ein Test. Die nächste Prüfung schließt ihn wieder.'] : await loadProblems();
  // Only the workflow's own issues: anyone can open one in a public repo.
  const open = api(`repos/${repo}/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100`).find((i) => i.title === TITLE);
  const action = decide(problems, open);
  console.log(action, problems);
  if (action === 'open') {
    const body = `${problems.map((p) => `- ${p}`).join('\n')}\n\nStand prüfen: ${HEALTH}\n\nSobald die Forward-Tests wieder laufen, schließt sich diese Meldung von selbst.`;
    api(`repos/${repo}/issues`, '-f', `title=${TITLE}`, '-f', `body=${body}`, '-f', `assignees[]=${process.env.GITHUB_REPOSITORY_OWNER}`);
  }
  if (action === 'close') {
    api(`repos/${repo}/issues/${open.number}/comments`, '-f', 'body=Die Forward-Tests laufen wieder.');
    api('-X', 'PATCH', `repos/${repo}/issues/${open.number}`, '-f', 'state=closed');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
