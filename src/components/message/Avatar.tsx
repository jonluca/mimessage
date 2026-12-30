import { useMemo, useState } from "react";
import type { Contact } from "electron-mac-contacts";
import { SystemSymbol } from "../SystemSymbol";

export const MessageAvatar = ({
  contact,
  size = 40,
  fallback,
}: {
  size?: number;
  fallback?: string;
  contact: null | undefined | Contact;
}) => {
  const image = contact?.contactThumbnailImage?.length ? contact.contactThumbnailImage : contact?.contactImage;
  const src = useMemo(() => (image?.length ? `data:image/png;base64,${image.toBase64()}` : undefined), [image]);
  const [failed, setFailed] = useState<string>();
  const name = contact?.parsedName || fallback || "";
  const hasImage = src && failed !== src;
  return (
    <span
      className={`message-avatar native-avatar native-avatar--circular${hasImage ? "" : " native-avatar--fallback"}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.4)) }}
    >
      {hasImage ? (
        <img alt={name} className="native-avatar-image" src={src} onError={() => setFailed(src)} />
      ) : (
        name
          .trim()
          .match(/^\p{L}/u)?.[0]
          .toLocaleUpperCase() || <SystemSymbol className="native-avatar-person-icon" name="person-fill" />
      )}
    </span>
  );
};
