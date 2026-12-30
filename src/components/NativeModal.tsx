import { type KeyboardEvent, type ReactElement, useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface NativeModalProps {
  allowBackdropClose?: boolean;
  children: ReactElement;
  className?: string;
  onClose?: () => void;
}

const focusable =
  ':is(button, [href], input, select, textarea, [tabindex]):not(:disabled, [tabindex="-1"], [aria-hidden="true"])';

function focusModal(root: HTMLDivElement | null) {
  if (!root || root.contains(document.activeElement)) {
    return;
  }
  (root.querySelector<HTMLElement>("[autofocus]") ?? root.querySelector<HTMLElement>(focusable) ?? root).focus();
}

export const NativeModal = ({ allowBackdropClose = false, children, className, onClose }: NativeModalProps) => {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // Capture focus before mounting the portal. React may autofocus a child during commit.
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    setMounted(true);
    return () => {
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement) {
        previous.focus();
      }
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Escape" && onClose) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab") {
      const root = event.currentTarget;
      const controls = Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter((node) =>
        node.checkVisibility(),
      );
      const first = controls[0] ?? root;
      const last = controls.at(-1) ?? root;
      if (document.activeElement === root || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  };

  if (!mounted) {
    return null;
  }
  return createPortal(
    <div
      ref={focusModal}
      onKeyDown={onKeyDown}
      className={["messages-modal-root", className].filter(Boolean).join(" ")}
      role="presentation"
      tabIndex={-1}
    >
      {allowBackdropClose && onClose ? (
        <button
          aria-hidden="true"
          className="messages-modal-backdrop-layer"
          tabIndex={-1}
          type="button"
          onClick={onClose}
        />
      ) : (
        <div className="messages-modal-backdrop-layer" aria-hidden="true" />
      )}
      <div className="messages-modal-content-layer" role="presentation">
        {children}
      </div>
    </div>,
    document.body,
  );
};
