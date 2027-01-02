// One address per page, so pages can be linked, reloaded and reached with the
// browser's back button. Firebase serves index.html for every path.
const PATHS = {
  dash: '/',
  multi: '/charts',
  pro: '/pro-terminal',
  auswertung: '/auswertung',
  autosettings: '/auto-trade',
  settings: '/einstellungen',
  log: '/log',
};

export const PAGE_TITLES = {
  dash: 'Dashboard',
  multi: 'Charts',
  pro: 'Pro-Terminal',
  auswertung: 'Auswertung',
  autosettings: 'Auto-Trade',
  settings: 'Einstellungen',
  log: 'Log',
};

export function pathForPage(page) {
  return PATHS[page] ?? '/';
}

// Older links have no path, only ?date= (log) or ?view=/?strategy= (Auswertung).
export function pageForLocation({ pathname, search }) {
  const path = pathname.replace(/\/+$/, '') || '/';
  const page = Object.keys(PATHS).find((key) => PATHS[key] === path) ?? 'dash';
  if (page !== 'dash') return page;
  const params = new URLSearchParams(search);
  if (params.get('date')) return 'log';
  if (params.get('view') || params.get('strategy')) return 'auswertung';
  return 'dash';
}
