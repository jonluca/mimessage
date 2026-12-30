import { useMimessage } from "../../context";
import { AttachmentView } from "./AttachmentView";
import { NativeModal } from "../NativeModal";
import { openFileAtLocation } from "../../hooks/dataHooks";
import { SystemSymbol } from "../SystemSymbol";

export const HighlightedMessage = () => {
  const highlightedMessage = useMimessage((state) => state.highlightedMessage);
  const setHighlightedMessage = useMimessage((state) => state.setHighlightedMessage);
  const handleClose = () => {
    setHighlightedMessage(null);
  };

  if (!highlightedMessage) {
    return null;
  }

  const title = highlightedMessage.transfer_name || "Attachment Preview";
  const path = highlightedMessage.filename;

  return (
    <NativeModal allowBackdropClose className="attachment-preview-backdrop" onClose={handleClose}>
      <dialog open aria-labelledby="attachment-preview-title" aria-modal="true" className="attachment-preview-window">
        <header className="attachment-preview-toolbar">
          <button
            type="button"
            aria-label="Close attachment preview"
            autoFocus
            className="attachment-preview-close"
            title="Close"
            onClick={handleClose}
          >
            <SystemSymbol name="xmark" />
          </button>
          <h1 className="attachment-preview-title" id="attachment-preview-title" title={title}>
            {title}
          </h1>
          <button
            aria-label={`Reveal ${title} in Finder`}
            className="attachment-preview-reveal"
            disabled={!path}
            title="Reveal in Finder"
            type="button"
            onClick={() => {
              if (path) {
                void openFileAtLocation(path);
              }
            }}
          >
            <SystemSymbol name="folder-fill" />
          </button>
        </header>
        <div className="attachment-preview-content">
          <AttachmentView expanded message={highlightedMessage} />
        </div>
      </dialog>
    </NativeModal>
  );
};
