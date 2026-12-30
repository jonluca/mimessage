import type { Chat, ConversationDetailsAction } from "../../interfaces";
import { MessageAvatar } from "../message/Avatar";
import { SystemSymbol } from "../SystemSymbol";

interface ConversationDetailsProps {
  chat: Chat | undefined;
  onAction: (action: ConversationDetailsAction) => void;
  onClose: () => void;
  showTimes: boolean;
}

const ACTIONS = [
  { icon: "phone-fill", label: "Call" },
  { icon: "video-fill", label: "FaceTime" },
  { icon: "envelope-fill", label: "Mail" },
  { icon: "rectangle-stack-fill", label: "Screen Sharing" },
] as const;

const TABS = ["Info", "Backgrounds", "Photos", "Links"] as const;

const SWITCHES = ["Hide Alerts", "Send Read Receipts", "Show in Shared with You", "Share Focus Status"];
const LINKS = [
  "Show in Contacts",
  "Block Contact",
  "Download Attachments in iCloud",
  "Turn On Contact Key Verification",
];

export const ConversationDetails = ({ chat, onAction, onClose, showTimes }: ConversationDetailsProps) => {
  const handles = chat?.handles || [];
  const contact = handles.length === 1 ? handles[0]?.contact : null;
  const identifier = handles.length === 1 ? handles[0].id : null;
  const phone = contact?.phoneNumbers?.[0] || (identifier && !identifier.includes("@") ? identifier : null);
  const email = contact?.emailAddresses?.[0] || (identifier?.includes("@") ? identifier : null);
  const postalAddress = contact?.postalAddresses
    ?.find((address) => address.trim())
    ?.split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(", ");

  const openEditMenu = async () => {
    const action = (await global.ipcRenderer.invoke(
      "showConversationDetailsEditMenu",
      showTimes,
    )) as ConversationDetailsAction | null;
    if (action) {
      onAction(action);
    }
  };

  return (
    <aside className="conversation-details" aria-label="Conversation details">
      <header className="conversation-details-toolbar draggable">
        <button type="button" className="conversation-details-close" aria-label="Close" onClick={onClose}>
          <SystemSymbol name="xmark" />
        </button>
        <button type="button" className="conversation-details-edit" onClick={() => void openEditMenu()}>
          Edit
        </button>
      </header>

      <div className="conversation-details-profile">
        <MessageAvatar contact={contact} fallback={chat?.name || "?"} size={58} />
        <h2>{chat?.name || "Unknown"}</h2>
      </div>

      <div className="conversation-details-actions" aria-label="Contact actions">
        {ACTIONS.map((action) => (
          <button
            type="button"
            key={action.label}
            className="conversation-details-action"
            aria-label={action.label}
            disabled
            title="Unavailable in Mimessage"
          >
            <span aria-hidden="true">
              <SystemSymbol name={action.icon} />
            </span>
          </button>
        ))}
      </div>

      <nav className="conversation-details-tabs" aria-label="Conversation details sections">
        {TABS.map((tab) => (
          <button
            type="button"
            key={tab}
            aria-current={tab === "Info" ? "page" : undefined}
            disabled={tab !== "Info"}
            title={tab === "Info" ? undefined : "Unavailable in Mimessage"}
          >
            {tab}
          </button>
        ))}
      </nav>

      <div className="conversation-details-scroll">
        <section className="conversation-details-map" aria-label="Location">
          <span className="conversation-details-map-marker">
            <MessageAvatar contact={contact} fallback={chat?.name || "?"} size={38} />
          </span>
          <span className="conversation-details-map-copy">
            <strong>Location Unavailable</strong>
            <small>View in Messages</small>
          </span>
        </section>

        <section className="conversation-details-group conversation-details-location-actions">
          <button disabled title="Manage in Messages" type="button">
            Hide My Location
          </button>
          <button disabled title="Manage in Messages" type="button">
            Stop Sharing My Location
          </button>
        </section>

        {(
          [
            ["phone", phone, "phone-fill"],
            ["email", email !== phone && email, "envelope-fill"],
            ["home", postalAddress, "location-fill"],
          ] as const
        ).map(([label, value, icon]) =>
          value ? (
            <section key={label} className="conversation-details-group conversation-details-contact-value">
              <span>
                <span className="conversation-details-contact-copy">
                  <small>{label}</small>
                  <strong>{value}</strong>
                </span>
                <span className="conversation-details-contact-icon" aria-hidden="true">
                  <SystemSymbol name={icon} />
                </span>
              </span>
            </section>
          ) : null,
        )}

        <section className="conversation-details-group conversation-details-switches">
          {SWITCHES.map((label) => (
            <label key={label} title="Manage in Messages">
              <span>{label}</span>
              <input disabled type="checkbox" />
            </label>
          ))}
        </section>

        <section className="conversation-details-group conversation-details-translate">
          <button disabled title="Manage in Messages" type="button">
            <span>Automatically Translate</span>
            <span className="conversation-details-disclosure">
              Unavailable
              <SystemSymbol name="chevron-up-down" />
            </span>
          </button>
        </section>

        {LINKS.map((label) => (
          <section key={label} className="conversation-details-group conversation-details-links">
            <button
              disabled
              title={label === "Show in Contacts" ? "Unavailable in Mimessage" : "Manage in Messages"}
              type="button"
              className={label === "Block Contact" ? "is-destructive" : undefined}
            >
              {label}
            </button>
          </section>
        ))}

        <p className="conversation-details-privacy">
          All iMessage conversations are securely encrypted end-to-end, so they can&apos;t be read while they&apos;re
          sent between devices. <span>Learn More…</span>
        </p>
      </div>
    </aside>
  );
};
