import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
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
      message: error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('ANIMEVERSE UI boundary caught error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center px-4 py-16">
          <div className="max-w-md rounded-lg border border-[#252525] bg-[#111111] p-8 text-center">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
              Recovery Mode
            </p>
            <h1 className="mt-2 font-display text-2xl font-bold text-white">
              Something interrupted this view
            </h1>
            <p className="mt-2 text-sm text-[#A1A1AA]">{this.state.message}</p>
            <div className="mt-6 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                }}
                className="inline-flex h-10 items-center rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] cursor-pointer"
              >
                Retry View
              </button>
              <a
                href="/"
                className="inline-flex h-10 items-center rounded-md border border-[#252525] bg-[#080808] px-5 text-sm font-medium text-white hover:border-[#404040]"
              >
                Back to Home
              </a>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
