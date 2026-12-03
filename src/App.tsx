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

  // The splash covers hydration, so the user never sees an empty dashboard
  // full of zeroes while the database is still being read.
  if (!splashDone) {
    return <SplashScreen loading={isLoading} onDone={handleSplashDone} />;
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
      case 'memories':
        return <MemoriesView />;
      case 'ai_assistant':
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
          {renderActiveTab()}
        </main>
      </div>

      {/* Global Modals */}
      <AuthModal />
      <QuickLogModal />
      <PendingReviewModal />
      <AccountSetupModal />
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
