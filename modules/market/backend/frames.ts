// The time frames the page reads the tape and the classic signals on. One window is six bars of the
// frame, so every frame is judged the same way — what the last six bars did against what six bars
// usually do there — and only the length of a bar changes: the 5m frame is the tape's own half hour,
// the daily frame six trading days. What a frame's move is worth is learned from that frame's own
// record, never from the half hour's: a 0.5% half hour is a jump, a 0.5% day is nothing.

export const FRAMES = ["5m", "15m", "60m", "4h", "1d"] as const;
export type Frame = (typeof FRAMES)[number];

/** Bars in one window, every frame. */
export const WINDOW_BARS = 6;

export interface FrameDef {
  /** The frame's short name, as the chart's interval tabs say it. */
  label: string;
  /** Minutes in one bar. */
  barMinutes: number;
  /** The window in the page's words. */
  windowLabel: string;
  /** Calendar days of bars the norms are learned from: the recent tape, as the half hour's two weeks are. */
  baselineDays: number;
  /** How far ahead a signal's follow-through is judged — hours up to a day — in bars of the frame, and the same in words. */
  horizonBars: number;
  horizonLabel: string;
}

export const FRAME_DEFS: Record<Frame, FrameDef> = {
  "5m": { label: "5分", barMinutes: 5, windowLabel: "近 30 分钟", baselineDays: 14, horizonBars: 12, horizonLabel: "1 小时" },
  "15m": { label: "15分", barMinutes: 15, windowLabel: "近 90 分钟", baselineDays: 14, horizonBars: 16, horizonLabel: "4 小时" },
  "60m": { label: "60分", barMinutes: 60, windowLabel: "近 6 小时", baselineDays: 60, horizonBars: 8, horizonLabel: "8 小时" },
  "4h": { label: "4小时", barMinutes: 240, windowLabel: "近 24 小时", baselineDays: 120, horizonBars: 6, horizonLabel: "24 小时" },
  "1d": { label: "日线", barMinutes: 1440, windowLabel: "近 6 日", baselineDays: 730, horizonBars: 1, horizonLabel: "次日" },
};

export const frameBarMs = (frame: Frame): number => FRAME_DEFS[frame].barMinutes * 60_000;
