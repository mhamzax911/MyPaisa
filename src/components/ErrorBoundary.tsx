import React from 'react';

/**
 * Error boundary (v4.3) — one broken component must never blank the
 * whole app again (the History crash did exactly that: a hook-order
 * error inside the detail modal unmounted everything and only
 * reopening the app helped).
 *
 * When a child throws during render, this shows a plain "something
 * went wrong" screen with a working Go back button. Pressing it:
 *   1. calls `onReset` FIRST, so the parent can clear the crashing
 *      state (e.g. the selected record that opened the modal), and
 *   2. remounts the children fresh (new React key), so no stale
 *      hook/component state from the crash survives.
 * The user is never stuck and never has to reopen the app.
 */
interface ErrorBoundaryProps {
  children?: React.ReactNode;
  /** Called when the user goes back, before children remount. Use it to clear the state that caused the crash (e.g. selected record). */
  onReset?: () => void;
  /** Heading shown on the fallback screen. */
  title?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  resetKey: number;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, resetKey: 0 };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    // Log the message only — never record contents or user data.
    // eslint-disable-next-line no-console
    console.error('My Paisa: a screen failed to show.', error.message);
  }

  private handleGoBack = (): void => {
    try {
      this.props.onReset?.();
    } catch {
      // A broken reset handler must not trap the user on this screen.
    }
    this.setState((prev) => ({ hasError: false, resetKey: prev.resetKey + 1 }));
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="mp-card mx-auto flex max-w-md flex-col items-center gap-3 p-6 text-center" role="alert">
          <p className="text-base font-bold">Something went wrong</p>
          <p className="text-xs leading-relaxed mp-text-3">
            This screen could not be shown. Your records are safe — nothing was deleted. Go back and try again.
          </p>
          <button
            type="button"
            onClick={this.handleGoBack}
            className="mp-brand-bg mp-tap rounded-xl px-6 py-3 text-sm font-bold"
            style={{ color: 'var(--brand-ink)' }}
          >
            Go back
          </button>
        </div>
      );
    }
    return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
  }
}
