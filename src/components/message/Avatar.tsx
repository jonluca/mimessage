import { useState } from "react";
import type { Contact } from "electron-mac-contacts";
import { SystemSymbol } from "../SystemSymbol";

// A contact can appear in many virtualized rows. Reuse its encoded image
// across mounts without keeping old contact lists alive after an import.
const imageSources = new WeakMap<Uint8Array, string>();
function imageSource(bytes: Uint8Array) {
  let src = imageSources.get(bytes);
  if (!src) {
    src = `data:image/png;base64,${bytes.toBase64()}`;
    imageSources.set(bytes, src);
  }
  return src;
}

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
  const src = image?.length ? imageSource(image) : undefined;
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
