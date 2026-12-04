// The market module's mark on a feed card: whether the classifier reads the report as lifting or
// weighing on gold. Neutral reports carry no mark — a badge on every card is noise. Drawn from
// what ServerModule.cardMarks answered, so nothing is fetched here.
import type { CardMarkPart } from "@aihot/web/modules";

const LABEL = {
  bullish: { text: "利多金价", tone: "bg-up/10 text-up" },
  bearish: { text: "利空金价", tone: "bg-down/10 text-down" },
} as const;

const CardMark: CardMarkPart = ({ mark }) => {
  const direction = typeof (mark as { direction?: unknown } | null)?.direction === "string" ? (mark as { direction: string }).direction : "";
  const label = LABEL[direction as keyof typeof LABEL];
  return label ? <span className={`inline-flex h-[18px] shrink-0 items-center rounded-full px-2 text-[11px] font-medium leading-none ${label.tone}`}>{label.text}</span> : null;
};

export default CardMark;
