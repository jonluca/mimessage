import OpenAI from "openai";
import { GPT4Tokenizer } from "gpt4-tokenizer";
import type { Chat, MessagesForChat } from "../interfaces";
import type { AiMessage } from "../context";
import { useMimessage } from "../context";

const encoder = new GPT4Tokenizer({ type: "gpt3" });
const tokenCount = (text: string) => encoder.encode(text).length;
const MESSAGE_TOKEN_LIMIT = 4096;

const generatePrompts = (
  newMessage: AiMessage,
  existingAiMessages: AiMessage[],
  previousHistory: MessagesForChat,
  chat: Chat,
): OpenAI.ChatCompletionMessageParam[] => {
  const { relation, aiPersonaInstructions } = useMimessage.getState();
  const instructions = aiPersonaInstructions.trim().slice(0, 2000);
  const lastInteracted = previousHistory.at(-1)?.date_obj ?? new Date();
  const firstHandle = chat.handles[0];
  const name = firstHandle?.contact?.parsedName || firstHandle?.id || chat.name || "the other person";
  const basePrompt = `You are ${name}, the ${relation} of the person you're talking to. You haven't spoken since ${lastInteracted.toDateString()}. Do NOT break character. Do NOT mention that you are an AI. If you can't do something, respond in the voice of the person you are pretending to be. You should provide emotional and friendly support. Reply in the same voice and style as the historical messages, including their punctuation and tone.`;
  const initialContent = instructions ? `${basePrompt}\n\nAdditional style guidance: ${instructions}` : basePrompt;
  const history = previousHistory
    .slice(-100)
    .filter((message) => (message.text || "").replace(/[\u{FFFC}-\u{FFFD}]/gu, "").trim());
  const historyMessages = [
    ...history.map((message) => ({
      content: message.text ?? "",
      role: message.is_from_me ? ("user" as const) : ("assistant" as const),
    })),
    ...existingAiMessages.flatMap((message) =>
      message.content && !message.pending && !message.errored ? [{ content: message.content, role: message.role }] : [],
    ),
  ];
  let tokens = tokenCount(initialContent) + tokenCount(newMessage.content);
  let start = historyMessages.length;
  while (start > 0) {
    tokens += tokenCount(historyMessages[start - 1].content);
    if (tokens > MESSAGE_TOKEN_LIMIT) {
      break;
    }
    start--;
  }
  return [
    { content: initialContent, role: "system" },
    ...historyMessages.slice(start),
    { content: newMessage.content, role: newMessage.role },
  ];
};

const runCompletion = async (
  messages: OpenAI.ChatCompletionMessageParam[],
): Promise<Pick<AiMessage, "content" | "role"> | null> => {
  const apiKey = useMimessage.getState().openAiKey?.trim();
  if (!apiKey) {
    return null;
  }
  const client = new OpenAI({ apiKey, dangerouslyAllowBrowser: true });
  const result = await client.chat.completions.create({ model: "gpt-4", messages });
  const message = result.choices[0]?.message;
  const content = message?.content ?? message?.refusal;
  return content?.trim() ? { content, role: "assistant" } : null;
};

export default { generatePrompts, runCompletion };
