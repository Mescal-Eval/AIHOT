// Stores a Yahoo Finance chart answer as the research series (backend/research.ts). Re-run about
// once a month, so the 60-minute and 4-hour records keep up with the tape. The worker reaches the
// chart endpoint itself, and the signal table's record is recomputed once the rows are in:
//   docker compose exec worker node modules/market/scripts/import-research-bars.ts --fetch
// Where the endpoint does not answer the site directly, download the answer wherever it does (a
// local proxy answered on 2026-12-17) and hand the file over:
//   curl -x http://127.0.0.1:<proxy port> 'https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?range=2y&interval=60m' -o gc-60m.json
//   docker cp gc-60m.json <worker container>:/tmp/gc-60m.json
//   docker compose exec worker node modules/market/scripts/import-research-bars.ts /tmp/gc-60m.json
import { readFileSync } from "node:fs";
import { closeDb, sql } from "@aihot/backend/db";
import { DEFAULT_UA, guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { importResearchBars, RESEARCH_BAR, RESEARCH_SOURCE, RESEARCH_SYMBOL, yahooBars } from "../backend/research.ts";
import { refreshSetupStats } from "../backend/setups.ts";

const CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?range=2y&interval=60m";

const file = process.argv[2];
if (!file) {
  console.error("usage: node modules/market/scripts/import-research-bars.ts (--fetch | <chart answer.json>)");
  process.exit(2);
}
const answer = file === "--fetch"
  ? JSON.parse(requireOk(await guardedFetch(CHART_URL, { headers: { "user-agent": DEFAULT_UA }, timeoutMs: 30_000, route: "direct", maxBytes: 8 * 1024 * 1024 }), "yahoo chart").text())
  : JSON.parse(readFileSync(file, "utf8"));
const bars = yahooBars(answer);
const written = await importResearchBars(bars);
const [stored] = await sql<{ bars: number; first: Date; last: Date }[]>`
  SELECT count(*)::int AS bars, min(ts) AS first, max(ts) AS last FROM market_research_bars
  WHERE source = ${RESEARCH_SOURCE} AND symbol = ${RESEARCH_SYMBOL} AND frame = ${RESEARCH_BAR}`;
console.log(`read ${bars.length} bars (${bars[0]?.ts.toISOString() ?? "-"} .. ${bars.at(-1)?.ts.toISOString() ?? "-"}), wrote ${written}; ${stored?.bars ?? 0} research bars stored, ${stored?.first.toISOString() ?? "-"} .. ${stored?.last.toISOString() ?? "-"}`);
console.log("record read off:", JSON.stringify(await refreshSetupStats()));
await closeDb();
