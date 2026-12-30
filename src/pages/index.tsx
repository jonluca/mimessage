import { useEffect } from "react";
import { Home } from "../components/Home";
import { useMimessage } from "../context";

export default function Index() {
  const setChatId = useMimessage((state) => state.setChatId);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.isComposing &&
        !e.defaultPrevented &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        setChatId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setChatId]);

  return (
    <main className="messages-page-root">
      <Home />
    </main>
  );
}
