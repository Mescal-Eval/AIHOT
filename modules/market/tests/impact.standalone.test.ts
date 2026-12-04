// What gold did after a report: moves are read off 1-minute closes at fixed horizons, a horizon not
// reached yet stays open, and the verdict compares the hour after publication with the classified
// direction.
import assert from "node:assert/strict";
import { test } from "node:test";
import { impactVerdict, priceImpact } from "../backend/impact.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 3, 8, minutes));
const published = at(0);
/** A tape drifting half a dollar a minute: +0.2083% at 15 minutes, +0.8333% at an hour. */
const closes = Array.from({ length: 241 }, (_, i) => ({ ts: at(i), close: 3600 + i * 0.5 }));
const near = (a: number | null | undefined, b: number) => a !== null && a !== undefined && Math.abs(a - b) < 1e-9;

test("moves are measured from the last close at or before publication, at 15 minutes, 1 hour and 4 hours", () => {
  const impact = priceImpact(published, closes, at(240))!;
  assert.equal(impact.base.price, 3600);
  assert.equal(impact.base.at, at(0).toISOString());
  const [m15, m60, m240] = impact.moves.map((m) => m.percent);
  assert.ok(near(m15, 7.5 / 36));
  assert.ok(near(m60, 30 / 36));
  assert.ok(near(m240, 120 / 36));
});

test("a horizon not reached yet stays open; the verdict reads the hour after publication", () => {
  const partial = priceImpact(published, closes.slice(0, 31), at(30))!;
  assert.ok(near(partial.moves[0]!.percent, 7.5 / 36));
  assert.equal(partial.moves[1]!.percent, null);
  assert.equal(partial.moves[2]!.percent, null);
  assert.equal(impactVerdict("bullish", partial), "pending");
  const full = priceImpact(published, closes, at(240))!;
  assert.equal(impactVerdict("bullish", full), "aligned");
  assert.equal(impactVerdict("bearish", full), "diverged");
  assert.equal(impactVerdict("neutral", full), "none");
  // A quieter hour than the minimum is the market not reacting, whichever way it points.
  const quiet = { ...full, moves: full.moves.map((m) => ({ ...m, percent: m.percent === null ? null : m.percent / 10 })) };
  assert.equal(impactVerdict("bullish", quiet), "flat");
  assert.equal(impactVerdict("bearish", quiet), "flat");
  assert.equal(impactVerdict("bullish", null), "pending");
});

test("over a closed market the first bar after publication is the base", () => {
  const late = closes.slice(0, 61).map((b) => ({ ...b, ts: new Date(b.ts.getTime() + 30 * 60_000) }));
  const impact = priceImpact(published, late, at(240))!;
  assert.equal(impact.base.at, late[0]!.ts.toISOString());
  assert.ok(near(impact.base.price, 3600));
  // Its 15-minute move is measured from that first bar, 30 minutes late.
  assert.ok(near(impact.moves[0]!.percent, 7.5 / 36));
});
