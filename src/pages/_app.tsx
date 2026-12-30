import "../styles/globals.css";
import "../styles/messages.css";

import { register } from "../config/registerEventHandlers";
import type { AppProps } from "next/app";
import { useEffect } from "react";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { permissionsReady, useDoesLocalDbExist, useHasAllowedPermissions, useInitialize } from "../hooks/dataHooks";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { Onboarding } from "../components/Onboarding";
import { useMimessage } from "../context";
import { NativeModal } from "../components/NativeModal";

const isProd = process.env.NODE_ENV === "production";
const QueryErrorNotice = () => {
  const message = useMimessage((state) => state.notice);
  if (!message) {
    return null;
  }

  return (
    <div className="app-inline-notice" role="alert">
      <strong>Couldn’t update Messages</strong>
      <span>{message}</span>
      <button type="button" aria-label="Dismiss error" onClick={() => useMimessage.setState({ notice: null })}>
        Dismiss
      </button>
    </div>
  );
};

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      console.error(error);
      useMimessage.setState({ notice: error.message });
    },
  }),
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: false,
      staleTime: Infinity,
      networkMode: "always",
    },
  },
});

const Initializing = ({
  error,
  onRetry,
  stage = "initializing",
}: {
  error: Error | null;
  onRetry?: () => void;
  stage?: "checking" | "initializing";
}) => {
  const title = error ? "Mimessage Couldn’t Open" : stage === "checking" ? "Opening Mimessage" : "Setting Up Mimessage";
  const description = error
    ? "Setup couldn’t be completed."
    : stage === "checking"
      ? "Checking your Messages library and permissions…"
      : "Preparing your message history…";

  return (
    <NativeModal className="setup-backdrop">
      <dialog
        open
        className="messages-modal messages-assistant setup-modal setup-initializing"
        aria-modal="true"
        aria-labelledby="initializing-title"
        aria-describedby="initializing-description"
        aria-busy={!error}
      >
        <header className="messages-modal-header setup-header">
          <h1 id="initializing-title" className="messages-modal-title setup-title">
            {title}
          </h1>
          <p id="initializing-description" className="messages-modal-subtitle setup-subtitle">
            {description}
          </p>
        </header>
        {error ? (
          <>
            <div className="messages-modal-content setup-error" role="alert">
              <p className="messages-inline-error setup-error-message">{error.message}</p>
            </div>
            <footer className="messages-modal-actions setup-actions">
              <button
                type="button"
                className="messages-modal-button messages-modal-button--primary setup-primary-button"
                onClick={onRetry}
              >
                Try Again
              </button>
            </footer>
          </>
        ) : (
          <div className="messages-modal-content setup-progress" role="status">
            <span className="native-spinner" aria-label="Preparing message history" />
          </div>
        )}
      </dialog>
    </NativeModal>
  );
};
const Messages = ({ Component, pageProps }: Pick<AppProps, "Component" | "pageProps">) => {
  const snapshot = useDoesLocalDbExist();
  const permissions = useHasAllowedPermissions();
  const ready = snapshot.data === true && permissionsReady(permissions.data);
  const initialization = useInitialize(ready);

  const failed = [snapshot, permissions, initialization].find((query) => query.isError && query.data === undefined);
  if (failed) {
    return <Initializing error={failed.error} onRetry={() => void failed.refetch()} />;
  }
  if (snapshot.isPending || permissions.isPending) {
    return <Initializing error={null} stage="checking" />;
  }
  if (!ready) {
    return <Onboarding />;
  }
  return initialization.isSuccess ? <Component {...pageProps} /> : <Initializing error={null} />;
};

const ProvidedApp = ({ Component, pageProps, router }: AppProps) => {
  useEffect(register, []);

  useEffect(() => {
    const updateWindowActivation = () => {
      document.documentElement.classList.toggle("window-inactive", !document.hasFocus());
    };
    updateWindowActivation();
    window.addEventListener("focus", updateWindowActivation);
    window.addEventListener("blur", updateWindowActivation);
    return () => {
      window.removeEventListener("focus", updateWindowActivation);
      window.removeEventListener("blur", updateWindowActivation);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <div className="mimessage-app-stack">
        <QueryErrorNotice />
        <div className={`mimessage-app-root${isProd ? " is-production" : ""}`}>
          <ErrorBoundary>
            {router.pathname === "/settings" ? (
              <Component {...pageProps} />
            ) : (
              <Messages Component={Component} pageProps={pageProps} />
            )}
          </ErrorBoundary>
        </div>
      </div>
      {!isProd && <ReactQueryDevtools />}
    </QueryClientProvider>
  );
};

export default ProvidedApp;
