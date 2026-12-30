import { useMimessage, WRAPPED_ALL_TIME_YEAR } from "../../context";
import { useEarliestMessageDate } from "../../hooks/dataHooks";

export const YearSelector = () => {
  const wrappedYear = useMimessage((state) => state.wrappedYear);
  const setWrappedYear = useMimessage((state) => state.setWrappedYear);

  const { data: earliestDate } = useEarliestMessageDate();

  const currentYear = new Date().getFullYear();
  const earliest = earliestDate?.getFullYear() ?? currentYear;
  const years = Array.from({ length: currentYear - earliest + 1 }, (_, index) => currentYear - index);

  return (
    <div className="wrapped-year-selector">
      <select
        className="wrapped-year-select"
        value={wrappedYear}
        onChange={(event) => setWrappedYear(Number(event.currentTarget.value))}
        aria-label="Show Wrapped statistics for year"
      >
        <option value={WRAPPED_ALL_TIME_YEAR}>All Time</option>
        {years.map((year) => (
          <option key={year} value={year}>
            {year}
          </option>
        ))}
      </select>
    </div>
  );
};
