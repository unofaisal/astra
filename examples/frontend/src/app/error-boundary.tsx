import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/**
 * Last line of defence: a rendering bug shows a calm message with a way
 * out instead of a blank screen. Saved chats are on the server, so
 * reloading loses nothing.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="fixed inset-0 grid place-items-center bg-bg p-6 text-fg">
        <div className="glass max-w-sm rounded-3xl p-6 text-center">
          <h1 className="text-lg font-medium">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted">
            The interface hit an unexpected problem. Your chats are saved on the server; reloading should bring you back.
          </p>
          <pre className="mt-3 max-h-24 overflow-auto rounded-lg bg-fg/8 p-2 text-left font-mono text-2xs text-subtle">
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 h-9 rounded-full bg-fg px-5 text-sm font-medium text-bg"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
