// One-off: stores a Yahoo Finance chart answer as the research series (backend/research.ts). The
// answer is downloaded outside the site — the endpoint answers a local proxy, not this machine's
// own address — for example:
//   curl -x http://127.0.0.1:<proxy port> 'https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?range=2y&interval=60m' -o gc-60m.json
// then, inside the worker container:
//   node modules/market/scripts/import-research-bars.ts /tmp/gc-60m.json
import { readFileSync } from "node:fs";
import { closeDb, sql } from "@aihot/backend/db";
import { importResearchBars, RESEARCH_BAR, RESEARCH_SOURCE, RESEARCH_SYMBOL, yahooBars } from "../backend/research.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: node modules/market/scripts/import-research-bars.ts <chart answer.json>");
  process.exit(2);
}
const bars = yahooBars(JSON.parse(readFileSync(file, "utf8")));
const written = await importResearchBars(bars);
const [stored] = await sql<{ bars: number; first: Date; last: Date }[]>`
  SELECT count(*)::int AS bars, min(ts) AS first, max(ts) AS last FROM market_research_bars
  WHERE source = ${RESEARCH_SOURCE} AND symbol = ${RESEARCH_SYMBOL} AND frame = ${RESEARCH_BAR}`;
console.log(`read ${bars.length} bars off ${file}, wrote ${written}; ${stored?.bars ?? 0} research bars stored, ${stored?.first.toISOString() ?? "-"} .. ${stored?.last.toISOString() ?? "-"}`);
await closeDb();
