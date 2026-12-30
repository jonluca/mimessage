import { useMemo, useSyncExternalStore } from "react";
import { useHandleMap } from "../../hooks/dataHooks";
import { SectionHeader, SectionWrapper } from "./Containers";
import { ErrorBoundary } from "../ErrorBoundary";
import type { WrappedChartStats } from "../../interfaces";
import { WRAPPED_HOUR_LABELS, WRAPPED_MONTH_LABELS } from "../../utils/wrapped-chart-labels";
import { Chart, CategoryScale, LinearScale, BarElement, Tooltip, type ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";

Chart.register(CategoryScale, LinearScale, BarElement, Tooltip);

const appearance = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
const subscribe = (changed: () => void) => {
  appearance?.addEventListener("change", changed);
  return () => appearance?.removeEventListener("change", changed);
};

const chartTheme = (dark: boolean) => {
  const style = typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const color = (property: string, fallback: string) => style?.getPropertyValue(property).trim() || fallback;
  const primary = color("--label-primary", dark ? "#fff" : "rgba(0,0,0,0.85)");
  const separator = color("--separator", "rgba(60,60,67,0.16)");
  const ticks = {
    color: color("--label-secondary", dark ? "rgba(255,255,255,0.56)" : "rgba(60,60,67,0.6)"),
    font: { family: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif", size: 11, weight: 400 as const },
    padding: 7,
  };
  const options: ChartOptions<"bar"> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 180 },
    layout: { padding: { top: 3, right: 3 } },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: color("--popover-background", dark ? "rgba(49,49,49,0.97)" : "rgba(246,246,246,0.96)"),
        bodyColor: primary,
        titleColor: primary,
        borderColor: separator,
        borderWidth: 1,
        cornerRadius: 7,
        displayColors: false,
        padding: 8,
      },
    },
    scales: {
      y: {
        beginAtZero: true,
        border: { display: false },
        grid: { color: separator, drawTicks: false },
        ticks: { ...ticks, maxTicksLimit: 5, precision: 0 },
      },
      x: {
        border: { display: false },
        grid: { display: false },
        ticks: { ...ticks, maxRotation: 0, minRotation: 0 },
      },
    },
  };
  return { options, backgroundColor: color("--accent", dark ? "#0091ff" : "#0088ff") };
};

const MessageChart = ({
  title,
  labels,
  counts,
  emptyMessage = "No dated messages available.",
}: {
  title: string;
  labels: (number | string)[];
  counts: number[];
  emptyMessage?: string;
}) => {
  const dark = useSyncExternalStore(
    subscribe,
    () => appearance?.matches ?? false,
    () => false,
  );
  const { options, backgroundColor } = useMemo(() => chartTheme(dark), [dark]);
  const data = useMemo(
    () => ({
      labels,
      datasets: [
        {
          label: title,
          data: counts,
          backgroundColor,
          borderRadius: 3,
          borderSkipped: false as const,
          maxBarThickness: 22,
        },
      ],
    }),
    [title, labels, counts, backgroundColor],
  );
  return (
    <SectionWrapper className="wrapped-chart-card">
      <SectionHeader>{title}</SectionHeader>
      <div className="wrapped-chart-canvas">
        <ErrorBoundary variant="section">
          {counts.some((count) => count > 0) ? (
            <Bar data={data} options={options} aria-label={title} />
          ) : (
            <p className="wrapped-chart-empty">{emptyMessage}</p>
          )}
        </ErrorBoundary>
      </div>
    </SectionWrapper>
  );
};

interface WrappedChartProps {
  stats: WrappedChartStats;
}

export const MessagesByYear = ({ stats }: WrappedChartProps) => (
  <MessageChart
    title="Messages by Year"
    labels={stats.byYear.map((item) => item.year)}
    counts={stats.byYear.map((item) => item.count)}
  />
);

export const MessagesByMonth = ({ stats }: WrappedChartProps) => (
  <MessageChart title="Messages by Month" labels={WRAPPED_MONTH_LABELS} counts={stats.byMonth} />
);

export const MessagesByHour = ({ stats }: WrappedChartProps) => (
  <MessageChart title="Messages by Hour" labels={WRAPPED_HOUR_LABELS} counts={stats.byHour} />
);

export const MessagesByPerson = ({ stats }: WrappedChartProps) => {
  const handles = useHandleMap();
  const data = useMemo(() => {
    const people = new Map<string, { count: number; label: string }>();
    for (const { handleId, count } of stats.byHandle) {
      const handle = handles[handleId];
      const key =
        handleId === 0 ? "you" : handle?.contact ? `contact:${handle.contact.identifier}` : `handle:${handleId}`;
      const existing = people.get(key);
      if (existing) {
        existing.count += count;
      } else {
        people.set(key, { count, label: handle?.contact?.parsedName || handle?.id || String(handleId) });
      }
    }
    const sorted = [...people.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return { labels: sorted.map((person) => person.label), counts: sorted.map((person) => person.count) };
  }, [handles, stats.byHandle]);
  return <MessageChart title="Messages by Person" {...data} emptyMessage="No participant messages available." />;
};
