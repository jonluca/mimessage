import { useMemo, useState, type ReactNode } from "react";
import { useMimessage, WRAPPED_ALL_TIME_YEAR } from "../../context";
import { participantKey, useChatMap, useHandleMap, useSlowWrappedStats, useWrappedStats } from "../../hooks/dataHooks";
import type { Chat, WrappedStats } from "../../interfaces";
import { GenericValue, SectionHeader, SectionWrapper } from "./Containers";
import { MessagesByHour, MessagesByMonth, MessagesByPerson, MessagesByYear } from "./Charts";
import { SimpleWordcloud } from "./WordCloud";
import { SystemSymbol } from "../SystemSymbol";

const TwoSidedSection = <T,>({
  title,
  data,
  render,
  leftTitle = "Sent",
  rightTitle = "Received",
}: {
  title: string;
  render: (value: T) => ReactNode;
  data: { sent: T[]; received: T[] };
  leftTitle?: string;
  rightTitle?: string;
}) => {
  const [expanded, setExpanded] = useState(false);
  const count = Math.max(data.sent.length, data.received.length);
  if (!count) {
    return null;
  }
  const column = (label: string, values: T[]) =>
    values.length > 0 && (
      <div className="wrapped-comparison-column">
        <h3 className="wrapped-comparison-title">{label}</h3>
        {values.slice(0, expanded ? 10 : 5).map(render)}
      </div>
    );
  return (
    <SectionWrapper className="wrapped-comparison-card">
      <SectionHeader>{title}</SectionHeader>
      <div className="wrapped-comparison-columns">
        {column(leftTitle, data.sent)}
        {column(rightTitle, data.received)}
      </div>
      {count > 5 && (
        <button
          type="button"
          className="wrapped-disclosure"
          aria-expanded={expanded}
          aria-label={`Show ${expanded ? "fewer" : "more"} ${title}`}
          onClick={() => setExpanded(!expanded)}
        >
          <span>{expanded ? "Show Less" : "Show More"}</span>
          <SystemSymbol name={expanded ? "chevron-up" : "chevron-down"} />
        </button>
      )}
    </SectionWrapper>
  );
};

const countPeople = (stats: WrappedStats, chats: Map<number, Chat>) => {
  const people = new Set<string>();
  for (const interactions of Object.values(stats.chatInteractions)) {
    for (const { chat_id } of interactions) {
      if (chat_id === null) {
        continue;
      }
      for (const handle of chats.get(chat_id)?.handles || []) {
        people.add(participantKey(handle));
      }
    }
  }
  return people.size;
};

const Stat = ({ label, value }: { label: string; value: number }) => (
  <SectionWrapper className="wrapped-stat-card">
    <SectionHeader>{label}</SectionHeader>
    <p className="wrapped-stat-value">{value.toLocaleString()}</p>
  </SectionWrapper>
);

const Dashboard = ({ stats, chat, allTime }: { stats: WrappedStats; chat?: Chat; allTime: boolean }) => {
  const chats = useChatMap();
  const handles = useHandleMap();
  const { data: words, isLoading, error, refetch } = useSlowWrappedStats();
  const people = useMemo(() => countPeople(stats, chats), [stats, chats]);
  const single = chat?.handles.length === 1;
  const renderChat = ({ chat_id, message_count }: WrappedStats["chatInteractions"]["sent"][number]) => (
    <GenericValue
      key={chat_id}
      text={single ? "" : (chat_id !== null && chats.get(chat_id)?.name) || "Unknown"}
      number={message_count}
    />
  );
  return (
    <div className="wrapped-dashboard-scroll">
      <div className="wrapped-summary-grid" aria-label="Message totals">
        <Stat label="Sent" value={stats.messageCount.sent} />
        <Stat label="Received" value={stats.messageCount.received} />
        {!single && <Stat label="People" value={people} />}
      </div>
      <div className="wrapped-card-grid wrapped-insight-grid">
        {!single &&
          (stats.handleInteractions ? (
            <TwoSidedSection
              title="Top People"
              data={stats.handleInteractions}
              render={({ handle_id, message_count }) => {
                const handle = handles[handle_id ?? ""];
                return (
                  <GenericValue
                    key={handle_id}
                    text={handle?.contact?.parsedName || handle?.id || "Unknown"}
                    number={message_count}
                  />
                );
              }}
            />
          ) : (
            <TwoSidedSection title="Top People" data={stats.chatInteractions} render={renderChat} />
          ))}
        <TwoSidedSection
          title="Busiest Days"
          data={stats.weekdayInteractions}
          render={({ weekday, message_count }) => <GenericValue key={weekday} text={weekday} number={message_count} />}
        />
        <TwoSidedSection
          title="Busiest Months"
          data={stats.monthlyInteractions}
          render={({ month, message_count }) => <GenericValue key={month} text={month} number={message_count} />}
        />
        <TwoSidedSection
          title="First Messages"
          data={stats.mostPopularOpeners}
          render={({ text, count }) => <GenericValue key={text} text={text} number={count} />}
        />
        <TwoSidedSection title="Late Night (12–4 AM)" data={stats.lateNightInteractions} render={renderChat} />
        {words && (
          <TwoSidedSection
            title="Favorite Words & Emoji"
            leftTitle="Words"
            rightTitle="Emojis"
            data={{ sent: words.topOneHundred, received: words.topEmojis }}
            render={([text, count]) => <GenericValue key={text} text={text} number={count} />}
          />
        )}
      </div>
      <div className="wrapped-card-grid wrapped-chart-grid">
        {allTime && <MessagesByYear stats={stats.chartStats} />}
        <MessagesByMonth stats={stats.chartStats} />
        <MessagesByHour stats={stats.chartStats} />
        {chat && !single && <MessagesByPerson stats={stats.chartStats} />}
      </div>
      <div className="wrapped-card-grid wrapped-wordcloud-grid">
        {error ? (
          <button className="wrapped-retry-button" type="button" onClick={() => void refetch()}>
            Retry favorite words
          </button>
        ) : (
          <SimpleWordcloud words={words?.topOneHundred} isLoading={isLoading} />
        )}
      </div>
    </div>
  );
};

export const SelectedWrap = () => {
  const { data: stats, isPending, refetch } = useWrappedStats();
  const year = useMimessage((state) => state.wrappedYear);
  const chatId = useMimessage((state) => state.chatId);
  const chats = useChatMap();
  const chat = chatId === null ? undefined : chats.get(chatId);
  const allTime = year === WRAPPED_ALL_TIME_YEAR;

  return (
    <main className="wrapped-dashboard" aria-labelledby="wrapped-title">
      <header className="wrapped-dashboard-header draggable">
        <h1 className="wrapped-dashboard-title" id="wrapped-title">
          {allTime ? "" : `${year} `}iMessage Wrapped
          {chat ? ` with ${chat.name}` : ""}
        </h1>
      </header>
      {isPending ? (
        <div className="wrapped-loading" aria-live="polite">
          <progress className="wrapped-progress" aria-label="Loading Wrapped statistics" />
          <p>Loading your message history…</p>
        </div>
      ) : !stats ? (
        <div className="wrapped-loading" role="alert">
          <p>Mimessage couldn’t load your Wrapped statistics.</p>
          <button className="wrapped-retry-button" type="button" onClick={() => void refetch()}>
            Retry
          </button>
        </div>
      ) : !stats.messageCount.sent && !stats.messageCount.received ? (
        <div className="wrapped-loading" role="status">
          <p>No messages were found for this period.</p>
        </div>
      ) : (
        <Dashboard key={`${year}-${chatId}`} stats={stats} chat={chat} allTime={allTime} />
      )}
    </main>
  );
};
