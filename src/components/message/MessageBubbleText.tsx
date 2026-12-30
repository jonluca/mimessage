import Highlighter from "react-highlight-words";
import { useMimessage } from "../../context";

export const MessageBubbleText = ({ text }: { text: string | null }) => {
  const filter = useMimessage((state) => state.filter?.trim());
  return (
    <div className="message_part">
      <div className="bubble">
        {filter ? <Highlighter searchWords={[filter]} autoEscape textToHighlight={text || ""} /> : text}
      </div>
    </div>
  );
};
