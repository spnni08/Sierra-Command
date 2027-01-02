import { useCallback, useEffect, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { AccountProvider } from './context/AccountProvider';
import TradeNotificationsProvider from './context/TradeNotificationsProvider';
import Header from './components/Header';
import Footer from './components/Footer';
import UpdateAvailableModal from './components/UpdateAvailableModal';
import TradeToasts from './components/TradeToasts';
import MultiChart from './pages/MultiChart';
import ProTerminal from './pages/ProTerminal';
import Dashboard from './pages/Dashboard';
import LogPage from './pages/LogPage';
import AutoTrade from './pages/AutoTrade';
import Settings from './pages/Settings';
import Auswertung from './pages/Auswertung';
import LoginGate from './components/LoginGate';
import SimpleDashboard from './pages/SimpleDashboard';
import { PAGE_TITLES, pageForLocation, pathForPage } from './lib/routes';

function Shell() {
  const { theme, simple } = useApp();
  // The address decides which page shows (see lib/routes.js). LogPage and
  // Auswertung keep their own query parameters (?date=, ?view=, ?strategy=).
  const [page, setPageState] = useState(() => pageForLocation(window.location));

  const setPage = useCallback((next) => {
    if (next === pageForLocation(window.location)) return;
    window.history.pushState(null, '', pathForPage(next));
    setPageState(next);
  }, []);

  useEffect(() => {
    const onPopState = () => setPageState(pageForLocation(window.location));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    document.title = `${PAGE_TITLES[page]} · Sierra Command`;
    // An old or unknown address becomes the page's own one, query kept.
    const path = pathForPage(page);
    if (window.location.pathname !== path) window.history.replaceState(null, '', path + window.location.search);
  }, [page]);

  return (
    <div
      className="sc-shell"
      data-theme={theme}
      style={{
        height: '100vh', minHeight: 600, display: 'grid', gridTemplateRows: '38px 30px 1fr 24px',
        background: 'var(--bg)', color: 'var(--txt)', fontFamily: "'IBM Plex Sans',system-ui,sans-serif",
        fontSize: 13, overflow: 'hidden',
      }}
    >
      <Header page={page} setPage={setPage} />

      <div style={{ overflow: 'hidden', minHeight: 0 }}>
        {page === 'multi' && <MultiChart />}
        {page === 'pro' && <ProTerminal />}
        {page === 'dash' && (simple
          ? <SimpleDashboard goTo={setPage} />
          : <Dashboard goAutoSettings={() => setPage('autosettings')} goLog={() => setPage('log')} />)}
        {page === 'log' && <LogPage />}
        {page === 'autosettings' && <AutoTrade />}
        {page === 'settings' && <Settings />}
        {page === 'auswertung' && <Auswertung />}
      </div>

      <Footer />
      <UpdateAvailableModal />
      <TradeToasts />
      <TradeNotificationsProvider />
    </div>
  );
}

export default function App() {
  return (
    <LoginGate>
      <AppProvider>
        <AccountProvider>
          <Shell />
        </AccountProvider>
      </AppProvider>
    </LoginGate>
  );
}
