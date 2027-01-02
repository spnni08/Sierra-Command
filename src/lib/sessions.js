// German names of the trading sessions, for the worker's keys as well as its
// labels (worker/src/lib/sessions.js's SESSION_LABELS).
const LABELS = {
  asia: 'Asien',
  london: 'London',
  new_york: 'New York',
  london_ny_overlap: 'London/New York',
  asia_london_overlap: 'Asien/London',
  outside: 'Außerhalb',
  Asia: 'Asien',
  'London/NY Overlap': 'London/New York',
  'Asia/London Overlap': 'Asien/London',
};

export function sessionLabel(session) {
  return LABELS[session] ?? session;
}
