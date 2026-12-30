import { composeNewMessage } from "../../context";
import { SystemSymbol } from "../SystemSymbol";

export const ComposeButton = () => (
  <button
    aria-label="New Message"
    className="toolbar-icon-button messages-compose-button"
    title="New Message"
    type="button"
    onClick={composeNewMessage}
  >
    <SystemSymbol name="compose" />
  </button>
);
