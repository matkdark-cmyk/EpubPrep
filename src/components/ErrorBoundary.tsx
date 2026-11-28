import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack?: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Error inesperado en la interfaz de EpubPrep.',
      stack: error?.stack,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[EpubPrep Renderer ErrorBoundary]', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen w-full book-canvas flex items-center justify-center p-6">
        <div className="book-page-panel max-w-lg w-full rounded-xl p-6 border border-[var(--border-strong)] shadow-xl">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[var(--danger-soft)] text-[var(--danger)] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-serif text-xl font-semibold text-[var(--ink-primary)]">
                Ocurrió un problema inesperado
              </h1>
              <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
                La interfaz de EpubPrep encontró un error no controlado. Tus archivos EPUB originales
                en disco no han sido modificados.
              </p>
            </div>
          </div>

          <div className="mt-4 rounded-lg bg-[var(--surface-inset)] border border-[var(--border-subtle)] p-3">
            <p className="font-mono text-xs text-[var(--danger)] break-words">
              {this.state.message}
            </p>
            {this.state.stack && (
              <details className="mt-2">
                <summary className="text-xs text-[var(--ink-muted)] cursor-pointer select-none">
                  Ver detalle técnico
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto text-[11px] font-mono text-[var(--ink-secondary)] whitespace-pre-wrap break-all">
                  {this.state.stack}
                </pre>
              </details>
            )}
          </div>

          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-fg)] hover:opacity-95 transition-opacity cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Recargar aplicación
            </button>
          </div>
        </div>
      </div>
    );
  }
}
