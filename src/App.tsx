import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useKeyboardInset, useScrollFocusedIntoView } from './lib/useKeyboard';
import { handleModalBack, useModalBackDepth } from './lib/modalStack';
import { useAndroidBackButton } from './lib/useAndroidBack';
import { FinancialProvider, useFinancials } from './state/FinancialContext';
import { Navbar } from './components/Navbar';
import { Navigation } from './components/Navigation';
import { DashboardView } from './components/DashboardView';
import { AccountsView } from './components/AccountsView';
import { AccountSetupModal } from './components/AccountSetupModal';
import { TransactionsView } from './components/TransactionsView';
import { BudgetsView } from './components/BudgetsView';
import { GoalsView } from './components/GoalsView';
import { BorrowLendView } from './components/BorrowLendView';
import { GroupsView } from './components/GroupsView';
import { PersonsView } from './components/PersonsView';
import { MemoriesView } from './components/MemoriesView';
import { AiAssistantView } from './components/AiAssistantView';
import { AnalyticsView } from './components/AnalyticsView';
import { SettingsView } from './components/SettingsView';
import { ItemTrackerView } from './components/ItemTrackerView';
import { AuthModal } from './components/AuthModal';
import { QuickLogModal } from './components/QuickLogModal';
import { PendingReviewModal } from './components/PendingReviewModal';
import { SplashScreen } from './components/SplashScreen';
import { PinLockScreen } from './components/PinLockScreen';
import { ErrorBoundary } from './components/ErrorBoundary';

const MainContent: React.FC = () => {
  const {
    activeTab,
    userProfile,
    isLoading,
    isUnlocked,
    isDark,
    goBack,
    canGoBack,
    consumePendingScroll,
    isMobileMenuOpen,
    setIsMobileMenuOpen,
  } = useFinancials();
  const [splashDone, setSplashDone] = useState(false);

  // Keeps the bottom nav out of the way of the soft keyboard, and keeps the
  // focused field visible. See src/lib/useKeyboard.ts for the full reasoning.
  useKeyboardInset();
  useScrollFocusedIntoView();
  const handleSplashDone = useCallback(() => setSplashDone(true), []);

  // P2: scroll position per navigation. Forward navigation scrolls to the
  // top; Back restores the position saved when that tab was left (see
  // FinancialContext navigateTo/goBack). The pending instruction is
  // consumed once, so StrictMode's double effect invocation cannot
  // re-apply a stale scroll after the user has already scrolled.
  useEffect(() => {
    const pending = consumePendingScroll();
    if (!pending) return;
    if (pending.kind === 'restore') {
      window.scrollTo(0, pending.y ?? 0);
    } else {
      window.scrollTo(0, 0);
    }
  }, [activeTab, consumePendingScroll]);

  // P2: Android hardware Back, in order — drawer, then the topmost open
  // modal (which steps back inside itself first where it has steps),
  // then the tab history. At the root with nothing open, NO listener is
  // registered (see useAndroidBackButton), so the OS default applies:
  // the app is minimised/exited by Android, never forced anywhere by code.
  const modalDepth = useModalBackDepth();
  const menuOpenRef = useRef(isMobileMenuOpen);
  menuOpenRef.current = isMobileMenuOpen;
  const handleHardwareBack = useCallback(() => {
    if (menuOpenRef.current) {
      setIsMobileMenuOpen(false);
      return;
    }
    if (handleModalBack()) return;
    goBack();
  }, [goBack, setIsMobileMenuOpen]);
  useAndroidBackButton(isMobileMenuOpen || modalDepth > 0 || canGoBack, handleHardwareBack);

  // P1-11: Escape behaves like hardware Back on desktop/web — drawer,
  // then topmost modal/inline form, then tab history.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (menuOpenRef.current) {
        setIsMobileMenuOpen(false);
        return;
      }
      if (handleModalBack()) return;
      if (canGoBack) goBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canGoBack, goBack, setIsMobileMenuOpen]);

  // P2: keep the browser/chrome theme-color in step with the app theme
  // (dark boot/status-bar in light mode looked broken).
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#09090B' : '#F4F5F7');
  }, [isDark]);

  // The splash covers hydration, so the user never sees an empty dashboard
  // full of zeroes while the database is still being read.
  if (!splashDone) {
    return <SplashScreen loading={isLoading} onDone={handleSplashDone} isDark={isDark} />;
  }

  // BUGFIX: the PIN toggle in Settings previously did nothing at all.
  if (userProfile.isPinProtected && !isUnlocked) {
    return <PinLockScreen />;
  }

  const renderActiveTab = () => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardView />;
      case 'transactions':
        return <TransactionsView />;
      case 'accounts':
        return <AccountsView />;
      case 'items':
        return <ItemTrackerView />;
      case 'budgets':
        return <BudgetsView />;
      case 'goals':
        return <GoalsView />;
      case 'borrow_lend':
        return <BorrowLendView />;
      case 'groups':
        return <GroupsView />;
      case 'persons':
        return <PersonsView />;
      case 'memories':
        return <MemoriesView />;
      case 'ai_assistant':
      case 'ai': // alias (Dashboard "Ask the assistant" sets 'ai') — context normalises it too
        return <AiAssistantView />;
      case 'analytics':
        return <AnalyticsView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div
      className={`min-h-screen font-sans transition-colors duration-200 mp-safe-top ${
        isDark
          ? 'bg-[#09090B] text-zinc-100'
          : 'theme-light bg-[#F4F5F7] text-slate-800'
      }`}
    >
      <Navbar />

      <div className="mx-auto flex max-w-7xl">
        <Navigation />

        <main className="mp-shell flex-1 py-4 pb-28 transition-all md:py-6 md:pb-10">
          {/* v4.3: a render error in one tab shows the friendly screen
              with a working Go back instead of a blank app. */}
          <ErrorBoundary>{renderActiveTab()}</ErrorBoundary>
        </main>
      </div>

      {/* Global Modals — inside the same boundary: a modal render error
          shows the friendly screen and remounts fresh on Go back. */}
      <ErrorBoundary>
        <AuthModal />
        <QuickLogModal />
        <PendingReviewModal />
        <AccountSetupModal />
      </ErrorBoundary>
    </div>
  );
};

export default function App() {
  return (
    <FinancialProvider>
      <MainContent />
    </FinancialProvider>
  );
}
