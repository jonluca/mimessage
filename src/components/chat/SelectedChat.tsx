import React, { useRef, useState } from "react";
import { type AiMessage, useMimessage } from "../../context";
import type { ChatListAggregate, MessageHistoryOrigin } from "../../hooks/dataHooks";
import { useChatById, useHandleMap, useMessagesForChatId } from "../../hooks/dataHooks";
import type { Message, MessagePageBoundaryContext, ConversationDetailsAction } from "../../interfaces";
import { getLocalMessageIndex, getTranscriptItemKey, MESSAGE_VIRTUAL_INDEX_BASE } from "../../utils/message-pagination";
import { AiMessageBubble, hasMessageDateDivider, MessageBubble } from "../message/MessageBubble";
import { SendMessageBox } from "./SendMessageBox";
import { SelectedChatFilterBar } from "./SelectedChatFilterBar";
import type { FlatIndexLocationWithAlign, VirtuosoHandle } from "react-virtuoso";
import { Virtuoso } from "react-virtuoso";
import { useShallow } from "zustand/react/shallow";
import { ErrorBoundary } from "../ErrorBoundary";
import { ConversationDetails } from "./ConversationDetails";
import { ExportChat } from "./ExportChat";

const isStoredMessage = (message: ChatListAggregate[number] | undefined): message is Message =>
  Boolean(message && !("role" in message) && !("divider" in message));

const belongsToSameBubbleGroup = (
  first: MessagePageBoundaryContext | Message | null | undefined,
  second: MessagePageBoundaryContext | Message | null | undefined,
) =>
  Boolean(
    first &&
    second &&
    Boolean(first.is_from_me) === Boolean(second.is_from_me) &&
    first.handle_id === second.handle_id &&
    first.service === second.service &&
    first.item_type === 0 &&
    second.item_type === 0 &&
    !hasMessageDateDivider(first, second),
  );

const getFocusedMessageIndex = (messages: ChatListAggregate, messageId: number | null) =>
  messageId ? messages.findIndex((message) => "message_id" in message && message.message_id === messageId) : -1;

interface TranscriptScrollAnchor {
  historyKey: string;
  interactionVersion: number;
  messageId: number;
  virtualIndex: number;
  offset: number;
}

const findRenderedMessage = (scroller: HTMLElement, messageId: number) =>
  scroller.querySelector<HTMLElement>(`.message-transcript-item[data-message-id="${messageId}"]`);

export const SelectedChat = () => {
  const { chatId, filter, messageIdToBringToFocus, regexSearch, setFilter, setMessageIdToBringToFocus } = useMimessage(
    useShallow((state) => ({
      chatId: state.chatId,
      filter: state.filter,
      messageIdToBringToFocus: state.messageIdToBringToFocus,
      regexSearch: state.regexSearch,
      setFilter: state.setFilter,
      setMessageIdToBringToFocus: state.setMessageIdToBringToFocus,
    })),
  );
  // Home keys this component by chat ID, so a new conversation starts fresh.
  const [historyOrigin, setHistoryOrigin] = useState<MessageHistoryOrigin>(messageIdToBringToFocus);
  const [showTimes, setShowTimes] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(Boolean(filter));
  const virtuoso = useRef<VirtuosoHandle>(null);
  const historyScroller = useRef<HTMLElement | null>(null);
  const activePageLoad = useRef<{ historyKey: string } | null>(null);
  const isAtBottom = useRef(true);
  const followingAiOutput = useRef(false);
  const previousAiState = useRef<{ count: number; last?: AiMessage }>({ count: 0 });
  const transcriptInteractionVersion = useRef(0);
  const effectiveHistoryOrigin = messageIdToBringToFocus ?? historyOrigin;
  const historyOriginKey =
    typeof effectiveHistoryOrigin === "number"
      ? `anchor:${effectiveHistoryOrigin}`
      : effectiveHistoryOrigin || "latest";
  const historyKey = `chat:${chatId ?? "none"}:${historyOriginKey}`;
  const searchKey = `chat:${chatId ?? "none"}:search:${regexSearch ? "regex" : "literal"}:${filter?.trim() || ""}`;
  const readyHistoryKey = useRef<string | null>(null);
  const currentHistoryKey = useRef(historyKey);

  React.useLayoutEffect(() => {
    currentHistoryKey.current = historyKey;
    readyHistoryKey.current = null;
  }, [historyKey]);

  const chat = useChatById(chatId);
  const handleMap = useHandleMap();
  const {
    fetchNextPage,
    fetchPreviousPage,
    hasNextPage,
    hasPreviousPage,
    historyData,
    historyError,
    isFetchingHistory,
    isFetchingNextPage,
    isFetchingPreviousPage,
    isHistoryLoading,
    isSearching,
    isSearchLoading,
    newestSuccessor,
    oldestPredecessor,
    prependedMessageCount,
    searchData,
    searchError,
    visibleAiMessages,
  } = useMessagesForChatId(chatId, effectiveHistoryOrigin);

  // Virtuoso reports virtual indices for rendering and range events. Its
  // scroll commands and initial location take offsets into the data array.
  const historyFirstItemIndex = MESSAGE_VIRTUAL_INDEX_BASE - prependedMessageCount;
  const currentFirstIndex = useRef(historyFirstItemIndex);
  React.useLayoutEffect(() => {
    currentFirstIndex.current = historyFirstItemIndex;
  }, [historyFirstItemIndex]);
  const searchFirstItemIndex = MESSAGE_VIRTUAL_INDEX_BASE;
  const historyCount = historyData.length;
  const searchCount = searchData.length;
  const isMultiMemberChat = (chat?.handles?.length || 0) > 1;
  const focusedMessageIndex = React.useMemo(
    () =>
      typeof effectiveHistoryOrigin === "number" ? getFocusedMessageIndex(historyData, effectiveHistoryOrigin) : -1,
    [historyData, effectiveHistoryOrigin],
  );
  const lastAiMessage = visibleAiMessages.at(-1);

  React.useEffect(() => {
    const previous = previousAiState.current;
    if (visibleAiMessages.length > previous.count && isAtBottom.current) {
      followingAiOutput.current = true;
    }
    previousAiState.current = { count: visibleAiMessages.length, last: lastAiMessage };
    if (previous.last === lastAiMessage || !followingAiOutput.current || isSearching || !historyCount) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      if (!followingAiOutput.current) {
        return;
      }
      virtuoso.current?.scrollToIndex({
        align: "end",
        behavior: "auto",
        index: historyCount - 1,
      });
      if (!lastAiMessage?.pending) {
        followingAiOutput.current = false;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [historyCount, isSearching, lastAiMessage, visibleAiMessages.length]);

  React.useEffect(() => {
    if (
      typeof effectiveHistoryOrigin === "number" &&
      !isHistoryLoading &&
      !isFetchingHistory &&
      focusedMessageIndex === -1
    ) {
      setHistoryOrigin(null);
      setMessageIdToBringToFocus(null);
    }
  }, [
    effectiveHistoryOrigin,
    focusedMessageIndex,
    isFetchingHistory,
    isHistoryLoading,
    setHistoryOrigin,
    setMessageIdToBringToFocus,
  ]);

  React.useEffect(() => {
    const virt = virtuoso.current;
    if (!virt || !messageIdToBringToFocus || focusedMessageIndex < 0) {
      return;
    }

    const index = focusedMessageIndex;
    virt.scrollToIndex({ index, align: "center" });
    const retry = window.setTimeout(() => {
      virt.scrollToIndex({ index, align: "center" });
    }, 100);
    const timeout = window.setTimeout(() => {
      setHistoryOrigin(messageIdToBringToFocus);
      setMessageIdToBringToFocus(null);
    }, 300);

    return () => {
      window.clearTimeout(retry);
      window.clearTimeout(timeout);
    };
  }, [focusedMessageIndex, messageIdToBringToFocus, setHistoryOrigin, setMessageIdToBringToFocus]);

  const renderTranscriptItem = React.useCallback(
    (
      messages: ChatListAggregate,
      firstItemIndex: number,
      virtualIndex: number,
      message: ChatListAggregate[number],
      boundaryContext?: {
        newestSuccessor: MessagePageBoundaryContext | null;
        oldestPredecessor: MessagePageBoundaryContext | null;
      },
    ) => {
      const index = getLocalMessageIndex(virtualIndex, firstItemIndex);
      const previousItem = messages[index - 1];
      const nextItem = messages[index + 1];

      if (!message) {
        return null;
      }

      if ("divider" in message) {
        return (
          <div className="message-transcript-item">
            <div data-index={index} className="ai-conversation-divider" role="separator" aria-label="AI conversation">
              <hr className="ai-conversation-divider-line" />
              <span className="ai-conversation-divider-label">AI conversation</span>
              <hr className="ai-conversation-divider-line" />
            </div>
          </div>
        );
      }

      const isAiMessage = "role" in message;
      const previousMessage = isStoredMessage(previousItem)
        ? previousItem
        : index === 0
          ? boundaryContext?.oldestPredecessor
          : null;
      const nextMessage = isStoredMessage(nextItem)
        ? nextItem
        : index === messages.length - 1
          ? boundaryContext?.newestSuccessor
          : null;
      return (
        <div
          data-index={index}
          data-message-id={"message_id" in message ? message.message_id : undefined}
          className={`message-transcript-item${isAiMessage ? " is-ai-message" : ""}`}
        >
          {isAiMessage ? (
            <AiMessageBubble message={message} showTimes={showTimes} />
          ) : (
            <MessageBubble
              handleMap={handleMap}
              showAvatar={isMultiMemberChat}
              message={message}
              previousMessage={previousMessage}
              showTimes={showTimes}
              isGroupedMessage={belongsToSameBubbleGroup(previousMessage, message)}
              isLastInGroup={!belongsToSameBubbleGroup(message, nextMessage)}
              isLastInTranscript={boundaryContext?.newestSuccessor === null && nextMessage === null}
            />
          )}
        </div>
      );
    },
    [handleMap, isMultiMemberChat, showTimes],
  );
  const historyItemRenderer = React.useCallback(
    (index: number, message: ChatListAggregate[number]) =>
      renderTranscriptItem(historyData, historyFirstItemIndex, index, message, {
        newestSuccessor,
        oldestPredecessor,
      }),
    [historyData, historyFirstItemIndex, newestSuccessor, oldestPredecessor, renderTranscriptItem],
  );
  const searchItemRenderer = React.useCallback(
    (index: number, message: ChatListAggregate[number]) =>
      renderTranscriptItem(searchData, searchFirstItemIndex, index, message),
    [renderTranscriptItem, searchData, searchFirstItemIndex],
  );

  const historyInitialTargetIndex =
    effectiveHistoryOrigin === "oldest"
      ? 0
      : focusedMessageIndex >= 0
        ? focusedMessageIndex
        : Math.max(historyCount - 1, 0);
  const historyInitialTopMostItemIndex = React.useMemo<FlatIndexLocationWithAlign | number>(
    () =>
      effectiveHistoryOrigin === "oldest"
        ? 0
        : {
            align: typeof effectiveHistoryOrigin === "number" ? "center" : "end",
            index: historyInitialTargetIndex,
          },
    [effectiveHistoryOrigin, historyInitialTargetIndex],
  );

  const jumpToBoundary = (position: "latest" | "oldest") => {
    setSearchOpen(false);
    setFilter(null);
    const nextOrigin = position === "oldest" ? "oldest" : null;
    setMessageIdToBringToFocus(null);
    if (effectiveHistoryOrigin !== nextOrigin) {
      setHistoryOrigin(nextOrigin);
      return;
    }
    virtuoso.current?.scrollToIndex({
      index: historyInitialTargetIndex,
      align: position === "oldest" ? "start" : "end",
    });
  };

  const capturePrependAnchor = React.useCallback((): TranscriptScrollAnchor | null => {
    const scroller = historyScroller.current;
    const firstMessage = historyData.find(isStoredMessage);
    if (!scroller || !firstMessage || !Number.isSafeInteger(firstMessage.message_id)) {
      return null;
    }
    const item = findRenderedMessage(scroller, firstMessage.message_id);
    return {
      virtualIndex: historyFirstItemIndex,
      historyKey,
      interactionVersion: transcriptInteractionVersion.current,
      messageId: firstMessage.message_id,
      offset: item ? item.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0,
    };
  }, [historyData, historyFirstItemIndex, historyKey]);

  const restorePrependAnchor = React.useCallback(
    async (anchor: TranscriptScrollAnchor, pageLoad: { historyKey: string }): Promise<void> => {
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
      });

      for (const delay of [0, 50, 150]) {
        if (delay) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
        }
        if (
          activePageLoad.current !== pageLoad ||
          currentHistoryKey.current !== anchor.historyKey ||
          transcriptInteractionVersion.current !== anchor.interactionVersion
        ) {
          return;
        }
        const scroller = historyScroller.current;
        const item = scroller ? findRenderedMessage(scroller, anchor.messageId) : undefined;
        if (!scroller) {
          return;
        }
        if (!item) {
          // A pending initial scroll may have moved the anchor out of the DOM.
          // Its virtual index stays stable across prepends.
          virtuoso.current?.scrollToIndex({
            index: getLocalMessageIndex(anchor.virtualIndex, currentFirstIndex.current),
            align: "start",
          });
          continue;
        }
        const currentOffset = item.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        const correction = currentOffset - anchor.offset;
        if (Math.abs(correction) > 0.5) {
          scroller.scrollTop += correction;
        }
      }
    },
    [],
  );

  const loadPage = async (direction: "older" | "newer") => {
    const older = direction === "older";
    // Virtuoso can emit the initial "at top" after it has already scrolled to
    // the requested message. Only prepend at the actual top of the list.
    if (older && (!historyScroller.current || historyScroller.current.scrollTop > 1)) {
      return;
    }
    if (
      !(older ? hasPreviousPage : hasNextPage) ||
      isFetchingHistory ||
      activePageLoad.current?.historyKey === historyKey
    ) {
      return;
    }
    const pageLoad = { historyKey };
    const anchor = older ? capturePrependAnchor() : null;
    activePageLoad.current = pageLoad;
    try {
      const fetchPage = older ? fetchPreviousPage : fetchNextPage;
      const result = await fetchPage({ cancelRefetch: false });
      if (anchor && !result.isError) {
        await restorePrependAnchor(anchor, pageLoad);
      }
    } finally {
      if (activePageLoad.current === pageLoad) {
        activePageLoad.current = null;
      }
    }
  };

  const markInteraction = () => {
    transcriptInteractionVersion.current++;
    followingAiOutput.current = false;
  };

  const historyEmptyMessage = historyError instanceof Error ? historyError.message : "No Messages";
  const searchEmptyMessage = searchError instanceof Error ? searchError.message : "No matching messages";
  const showLoading = isSearching ? isSearchLoading : isHistoryLoading || isFetchingPreviousPage || isFetchingNextPage;

  const handleDetailsAction = (action: ConversationDetailsAction) => {
    if (action === "timestamps") {
      setShowTimes((value) => !value);
    } else if (action === "search") {
      if (searchOpen) {
        setFilter(null);
      }
      setSearchOpen(!searchOpen);
    } else if (action === "first" || action === "latest") {
      jumpToBoundary(action === "first" ? "oldest" : "latest");
    } else if (action === "export") {
      setExportOpen(true);
    }
  };

  return (
    <main className={`conversation-pane${detailsOpen ? " has-details" : ""}`}>
      <ErrorBoundary>
        {exportOpen && <ExportChat onClose={() => setExportOpen(false)} />}
        <div className="conversation-thread">
          <SelectedChatFilterBar
            detailsOpen={detailsOpen}
            onToggleDetails={() => setDetailsOpen((value) => !value)}
            searchOpen={searchOpen}
          />
          {showLoading && <progress className="thread-loading-bar" aria-label="Loading conversation" />}
          <div
            className="message-transcript"
            aria-busy={showLoading}
            onKeyDownCapture={markInteraction}
            onPointerDownCapture={markInteraction}
            onPointerMoveCapture={(event) => {
              if (event.buttons) {
                markInteraction();
              }
            }}
            onTouchMoveCapture={markInteraction}
            onWheelCapture={markInteraction}
          >
            <div
              className="message-transcript-layer"
              role={isSearching ? undefined : "log"}
              aria-label={isSearching ? undefined : "Conversation transcript"}
              aria-hidden={isSearching || undefined}
              style={{ visibility: isSearching ? "hidden" : "visible", pointerEvents: isSearching ? "none" : "auto" }}
            >
              {historyCount > 0 && (
                <Virtuoso
                  key={historyKey}
                  className="message-transcript-list"
                  computeItemKey={getTranscriptItemKey}
                  data={historyData}
                  firstItemIndex={historyFirstItemIndex}
                  initialTopMostItemIndex={historyInitialTopMostItemIndex}
                  itemContent={historyItemRenderer}
                  overscan={100}
                  increaseViewportBy={{ top: 300, bottom: 600 }}
                  ref={virtuoso}
                  scrollerRef={(element) => {
                    historyScroller.current = element instanceof HTMLElement ? element : null;
                  }}
                  atBottomStateChange={(atBottom) => {
                    isAtBottom.current = atBottom;
                  }}
                  atTopStateChange={(atTop) => {
                    if (atTop && readyHistoryKey.current === historyKey) {
                      void loadPage("older");
                    }
                  }}
                  rangeChanged={({ startIndex, endIndex }) => {
                    const initialTargetIndex = historyFirstItemIndex + historyInitialTargetIndex;
                    if (startIndex <= initialTargetIndex && endIndex >= initialTargetIndex) {
                      readyHistoryKey.current = historyKey;
                    }
                    if (startIndex === historyFirstItemIndex && readyHistoryKey.current === historyKey) {
                      void loadPage("older");
                    }
                  }}
                  endReached={() => {
                    void loadPage("newer");
                  }}
                />
              )}
              {!isHistoryLoading && !historyCount ? (
                <div className="empty-transcript message-transcript-empty-overlay">{historyEmptyMessage}</div>
              ) : null}
            </div>
            {isSearching ? (
              <div className="message-transcript-layer" role="log" aria-label="Conversation search results">
                {!isSearchLoading && searchCount ? (
                  <Virtuoso
                    key={searchKey}
                    className="message-transcript-list"
                    computeItemKey={getTranscriptItemKey}
                    data={searchData}
                    firstItemIndex={searchFirstItemIndex}
                    initialTopMostItemIndex={{ align: "end", index: searchCount - 1 }}
                    itemContent={searchItemRenderer}
                    overscan={100}
                    increaseViewportBy={{ top: 300, bottom: 600 }}
                  />
                ) : null}
                {!isSearchLoading && !searchCount ? (
                  <div className="empty-transcript message-transcript-empty-overlay">{searchEmptyMessage}</div>
                ) : null}
              </div>
            ) : null}
          </div>
          <SendMessageBox />
        </div>
        {detailsOpen ? (
          <ConversationDetails
            chat={chat}
            onAction={handleDetailsAction}
            onClose={() => setDetailsOpen(false)}
            showTimes={showTimes}
          />
        ) : null}
      </ErrorBoundary>
    </main>
  );
};
