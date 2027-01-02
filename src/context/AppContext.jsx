import { createContext, useContext, useEffect, useState, useMemo } from 'react';

const AppContext = createContext(null);

const TRADE_NOTIFICATIONS_KEY = 'sierra.tradeNotificationsEnabled';
const VIEW_MODE_KEY = 'sierra.viewMode';
const LAST_VISITED_KEY = 'sierra.lastVisitedByGroup';

function readLastVisitedByGroup() {
  try {
    const raw = localStorage.getItem(LAST_VISITED_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function readViewMode() {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'simple' ? 'simple' : 'pro';
  } catch {
    return 'pro';
  }
}

function readTradeNotificationsSetting() {
  try {
    const raw = localStorage.getItem(TRADE_NOTIFICATIONS_KEY);
    return raw === null ? true : raw === 'true'; // default ON
  } catch {
    return true; // localStorage unavailable (private mode etc.) — keep default
  }
}

export function AppProvider({ children }) {
  const [theme, setTheme] = useState('dark');
  const [mode, setModeState] = useState(readViewMode); // 'pro' | 'simple'
  // On <html> too, for the page background and the browser's own controls.
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const [settingsUnlocked, setSettingsUnlocked] = useState(false);
  const [tradeNotificationsEnabled, setTradeNotificationsEnabled] = useState(readTradeNotificationsSetting);
  const [lastVisitedByGroup, setLastVisitedByGroup] = useState(readLastVisitedByGroup);

  const setMode = (next) => {
    setModeState(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // localStorage unavailable — the view stays in-memory for this session
    }
  };

  const setLastVisited = (groupKey, pageKey) => {
    setLastVisitedByGroup(prev => {
      const next = { ...prev, [groupKey]: pageKey };
      try {
        localStorage.setItem(LAST_VISITED_KEY, JSON.stringify(next));
      } catch {
        // localStorage unavailable — tracked in-memory only for this session
      }
      return next;
    });
  };

  const setTradeNotifications = (enabled) => {
    setTradeNotificationsEnabled(enabled);
    try {
      localStorage.setItem(TRADE_NOTIFICATIONS_KEY, String(enabled));
    } catch {
      // localStorage unavailable — setting stays in-memory for this session
    }
  };

  const value = useMemo(() => ({
    theme,
    toggleTheme: () => setTheme(t => (t === 'dark' ? 'light' : 'dark')),
    dense: mode === 'pro',
    simple: mode === 'simple',
    setPro: () => setMode('pro'),
    setSimple: () => setMode('simple'),
    settingsUnlocked,
    unlockSettings: () => setSettingsUnlocked(true),
    lockSettings: () => setSettingsUnlocked(false),
    tradeNotificationsEnabled,
    setTradeNotifications,
    lastVisitedByGroup,
    setLastVisited,
  }), [theme, mode, settingsUnlocked, tradeNotificationsEnabled, lastVisitedByGroup]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
