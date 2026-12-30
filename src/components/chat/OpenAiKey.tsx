import { useRef, useState } from "react";
import { updatePreferences, useMimessage } from "../../context";
import {
  useCreateSemanticEmbeddings,
  useEmbeddingsCreationProgress,
  useSemanticSearchStats,
} from "../../hooks/dataHooks";
import prettyMilliseconds from "pretty-ms";
import { NativeModal } from "../NativeModal";
import { SystemSymbol } from "../SystemSymbol";

export const OpenAiKey = () => {
  return (
    <div className="composer-key-setup">
      <span className="composer-add-button composer-key-add-button" aria-hidden="true">
        <SystemSymbol name="plus" />
      </span>
      <div
        aria-disabled="true"
        aria-label="iMessage. Add an OpenAI API key in Settings to enable AI Messages."
        className="composer-key-button"
        role="textbox"
      >
        <span className="composer-key-placeholder">iMessage</span>
        <span className="message-composer-audio-icon" aria-hidden="true">
          <SystemSymbol name="waveform" />
        </span>
      </div>
      <span className="message-composer-emoji-icon composer-key-emoji-button" aria-hidden="true">
        <SystemSymbol name="face-smiling" />
      </span>
    </div>
  );
};

const humanReadableMinutes = (minutes: number) => {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return "Unknown";
  }

  return prettyMilliseconds(minutes * 60 * 1000, { verbose: true, secondsDecimalDigits: 0 });
};

const SemanticSearchModal = ({ onClose }: { onClose: () => void }) => {
  const openAiKey = useMimessage((state) => state.openAiKey);
  const [showStats, setShowStats] = useState(false);
  const [startTime, setStartTime] = useState<null | number>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const { mutateAsync, isPending: isCreatingEmbeddings } = useCreateSemanticEmbeddings();
  const { data: stats, isFetching } = useSemanticSearchStats(showStats);
  const { data: progress } = useEmbeddingsCreationProgress(isCreatingEmbeddings);
  const hasProgressInEmbeddings = isCreatingEmbeddings || progress?.status === "running";
  const ref = useRef<HTMLInputElement>(null);
  const onSubmit = async () => {
    if (hasProgressInEmbeddings) {
      return;
    }
    const key = ref.current?.value.trim();
    if (!key) {
      setInlineError("Enter an OpenAI API key to create the index.");
      return;
    }
    setInlineError(null);
    updatePreferences({ openAiKey: key });
    setStartTime(Date.now());
    try {
      await mutateAsync({ openAiKey: key });
      onClose();
    } catch (e) {
      console.error(e);
      setInlineError(e instanceof Error ? e.message : "Mimessage couldn’t create the search index.");
      setStartTime(null);
    }
  };

  const completed = progress?.completedRecords ?? 0;
  const totalMessages = progress?.totalRecords ?? 0;
  const leftToComplete = Math.max(totalMessages - completed, 0);
  const timeElapsed = startTime ? (Date.now() - startTime) / 60_000 : 0;
  const timeRemaining =
    completed > 0 && timeElapsed > 0 ? humanReadableMinutes(leftToComplete / (completed / timeElapsed)) : "Unknown";

  return (
    <NativeModal className="semantic-search-backdrop" onClose={onClose}>
      <dialog
        open
        aria-busy={hasProgressInEmbeddings}
        aria-describedby="semantic-search-description"
        aria-labelledby="semantic-search-title"
        aria-modal="true"
        className="messages-modal messages-sheet semantic-search-modal"
      >
        <header className="messages-modal-header semantic-search-header">
          <h1 className="messages-modal-title" id="semantic-search-title">
            Set Up Semantic Search
          </h1>
          <p className="messages-modal-subtitle" id="semantic-search-description">
            Search by meaning instead of exact words. Mimessage will create an AI index of your messages using your
            OpenAI API key. Creating the index may take a while and incur API charges.
          </p>
        </header>

        <div className="messages-modal-content semantic-search-content">
          {isFetching && <progress className="semantic-search-loading" aria-label="Calculating estimates" />}
          {hasProgressInEmbeddings ? (
            <div className="semantic-search-progress" role="status" aria-live="polite">
              <div className="semantic-search-progress-heading">
                <strong>Creating search index…</strong>
                <span>{totalMessages ? `${Math.min(Math.round((completed / totalMessages) * 100), 100)}%` : "0%"}</span>
              </div>
              <progress
                className="semantic-search-progress-bar"
                max={totalMessages || 1}
                value={Math.min(completed, totalMessages || 1)}
              />
              <p className="semantic-search-progress-label">
                {completed.toLocaleString()} of {totalMessages.toLocaleString()} messages indexed
              </p>
            </div>
          ) : (
            <div className="semantic-search-field-group">
              <label className="messages-field-row semantic-search-field-row" htmlFor="semantic-search-api-key">
                <span className="semantic-search-field-label">API key:</span>
                <input
                  autoFocus
                  autoComplete="off"
                  className="messages-text-field semantic-search-key-field"
                  defaultValue={openAiKey || ""}
                  id="semantic-search-api-key"
                  maxLength={500}
                  placeholder="Enter your OpenAI API key"
                  ref={ref}
                  type="password"
                  aria-invalid={Boolean(inlineError)}
                  onChange={() => inlineError && setInlineError(null)}
                  onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && void onSubmit()}
                />
              </label>
              <p className="semantic-search-field-note">
                Your key stays on this Mac and is sent only to OpenAI when building or using the search index.
              </p>
              {inlineError && (
                <p className="messages-inline-error semantic-search-error" role="alert">
                  {inlineError}
                </p>
              )}
            </div>
          )}
          {stats && (
            <dl className="semantic-search-stats">
              <div className="semantic-search-stat">
                <dt>Unique messages</dt>
                <dd>{stats.totalMessages.toLocaleString()}</dd>
              </div>
              <div className="semantic-search-stat">
                <dt>Estimated cost</dt>
                <dd>{stats.estimatedPrice.toLocaleString("en", { currency: "USD", style: "currency" })}</dd>
              </div>
              <div className="semantic-search-stat">
                <dt>Total tokens</dt>
                <dd>{stats.totalTokens.toLocaleString()}</dd>
              </div>
              <div className="semantic-search-stat">
                <dt>Estimated time</dt>
                <dd>
                  {hasProgressInEmbeddings && completed > 0
                    ? timeRemaining
                    : humanReadableMinutes(stats.estimatedTimeMin)}
                </dd>
              </div>
              <div className="semantic-search-stat">
                <dt>Average tokens per message</dt>
                <dd>{stats.averageTokensPerLine.toLocaleString()}</dd>
              </div>
              <div className="semantic-search-stat">
                <dt>Messages already indexed</dt>
                <dd>{Math.max(stats.completedAlready || 0, completed).toLocaleString()}</dd>
              </div>
            </dl>
          )}
        </div>
        <footer className="messages-modal-actions semantic-search-actions">
          {!stats && (
            <button
              type="button"
              className="semantic-search-estimate-button"
              disabled={hasProgressInEmbeddings}
              onClick={() => setShowStats(true)}
            >
              Estimate Time &amp; Cost
            </button>
          )}
          <span className="semantic-search-action-spacer" aria-hidden="true" />
          <button type="button" onClick={onClose}>
            {hasProgressInEmbeddings ? "Continue in Background" : "Cancel"}
          </button>
          {!hasProgressInEmbeddings && (
            <button type="button" className="messages-modal-button--primary" onClick={() => void onSubmit()}>
              Create Index
            </button>
          )}
        </footer>
      </dialog>
    </NativeModal>
  );
};

export const SemanticSearchInfo = () => {
  const [modalOpen, setModalOpen] = useState(false);
  const openSetup = async () => {
    try {
      if (await global.ipcRenderer.invoke("doesLocalDbCopyExist")) {
        setModalOpen(true);
      } else {
        useMimessage.setState({ notice: "Import Messages before setting up semantic search." });
      }
    } catch {
      useMimessage.setState({ notice: "Couldn’t check your Messages library. Try again." });
    }
  };

  return (
    <div className="semantic-search-info">
      {modalOpen && <SemanticSearchModal onClose={() => setModalOpen(false)} />}
      <button
        type="button"
        aria-label="Set up semantic search"
        className="semantic-search-info-button"
        title="Set up semantic search"
        onClick={() => void openSetup()}
      >
        <SystemSymbol name="sparkles" />
        <span>Set Up…</span>
      </button>
    </div>
  );
};
