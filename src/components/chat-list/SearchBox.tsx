import { useEffect, useRef, useState } from "react";
import { useMimessage } from "../../context";
import { SystemSymbol } from "../SystemSymbol";

const LITERAL_SEARCH_DELAY_MS = 140;

const clearSearch = () => useMimessage.setState({ search: null, globalSearch: null, selectedSearchMessageId: null });

export const SearchBar = () => {
  const value = useMimessage((state) => state.search || "");
  const committed = useMimessage((state) => state.globalSearch);
  const semantic = useMimessage((state) => state.useSemanticSearch);
  const query = value.trim() || null;

  useEffect(() => {
    if (semantic || query === committed) {
      return;
    }
    const timer = setTimeout(() => useMimessage.setState({ globalSearch: query }), LITERAL_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [committed, query, semantic]);

  return (
    <search className="conversation-search-wrap">
      <div className="conversation-search">
        <SystemSymbol className="conversation-search-icon" name="magnifyingglass" />
        <input
          className="conversation-search-input"
          value={value}
          aria-label="Search Messages"
          type="search"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            const search = event.currentTarget.value;
            if (search.trim()) {
              useMimessage.setState({ search, selectedSearchMessageId: null });
            } else {
              clearSearch();
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            if (event.key === "ArrowDown") {
              const firstResult = document.querySelector<HTMLElement>(
                ".sidebar-search-results [data-search-result]:not(:disabled)",
              );
              if (firstResult) {
                event.preventDefault();
                firstResult.focus();
              }
            }
            if (event.key === "Enter") {
              useMimessage.setState({ globalSearch: query });
            }
            if (event.key === "Escape") {
              event.preventDefault();
              clearSearch();
            }
          }}
          placeholder="Search"
        />
        {value ? (
          <button type="button" className="conversation-search-clear" aria-label="Clear search" onClick={clearSearch}>
            <SystemSymbol name="xmark-circle-fill" />
          </button>
        ) : null}
      </div>
    </search>
  );
};

export const Filter = () => {
  const filter = useMimessage((state) => state.filter);
  const setFilter = useMimessage((state) => state.setFilter);
  const regexSearch = useMimessage((state) => state.regexSearch);
  const [value, setValue] = useState(filter || "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    setValue(filter || "");
    return () => clearTimeout(timer.current);
  }, [filter]);

  return (
    <div className="thread-search-wrap">
      <input
        className="thread-search-input"
        autoFocus
        value={value}
        aria-label="Filter this conversation"
        type="search"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          const nextValue = event.currentTarget.value;
          setValue(nextValue);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setFilter(nextValue || null), regexSearch ? 350 : LITERAL_SEARCH_DELAY_MS);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && value) {
            event.preventDefault();
            clearTimeout(timer.current);
            setValue("");
            setFilter(null);
          }
        }}
        placeholder="Filter this conversation"
      />
      <label title="Match a regular expression">
        <input
          type="checkbox"
          checked={regexSearch}
          onChange={(event) => useMimessage.setState({ regexSearch: event.currentTarget.checked })}
        />
        Regex
      </label>
    </div>
  );
};
