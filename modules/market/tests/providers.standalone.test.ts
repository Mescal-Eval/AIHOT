// Provider parsers on payloads captured live from the endpoints (2026-12-01 and 2026-12-09), the comment
// grounding guard, and the eastmoney fixed-point scale — the only places that know each source's
// wire format. When a source changes its layout, fix the parser and this file together.
import assert from "node:assert/strict";
import { test } from "node:test";
import { quotesFromSinaText } from "../backend/providers/sina.ts";
import { candlesFromEastKlines, quoteFromEastBars, quoteFromEastData } from "../backend/providers/eastmoney.ts";
import { CANDLE_SYMBOLS, EQUITY_SYMBOLS, ETF_SYMBOLS, FAST_SYMBOLS, SINA_FAST, symbolDef, SYMBOLS } from "../backend/symbols.ts";
import { asiaEquitiesOpen } from "../backend/quotes.ts";
import { allowedNumbers, clipComment, commentUsable, fallbackComment, grounded } from "../backend/commentary.ts";

const SINA_TEXT = `var hq_str_hf_XAU="3634.71,3626.590,3634.71,3635.06,3642.99,3587.44,14:21:00,3626.59,3628.57,0,0,0,2026-12-01,伦敦金（现货黄金）";
var hq_str_hf_GC="3661.396,,3660.500,3660.900,3669.400,3613.100,14:21:22,3665.800,3653.000,0,3,1,2026-12-01,纽约黄金,0";
var hq_str_hf_XAG="45.39,46.09,45.39,45.44,46.09,45.37,10:13:00,45.90,45.95,0,0,0,2026-12-04,伦敦银（现货白银）";
var hq_str_DINIW="14:21:21,104.4056,104.4056,104.4323,1328,104.4505,104.4557,104.3229,104.4056,美元指数,2026-12-01";
var hq_str_fx_susdcny="14:20:01,6.6526000000,6.6527000000,6.6528000000,15.0000000000,6.6530000000,6.6535000000,6.6520000000,6.6526000000,在岸人民币,-0.0030,-0.0002,0.0015,此行情由新浪财经计算得出,0.0000,0.0000,,2026-12-01";
var hq_str_nf_AU0="黄金连续,150000,811.600,817.940,804.400,808.200,808.080,808.200,808.200,810.580,810.720,1,2,163818.000,294315,沪,黄金,2026-12-09,1,,,,,,,,,810.593,808.040,1,808.000,4,807.980,7,807.920,5,808.260,1,808.380,3,808.400,1,808.440,11";
var hq_str_gds_AU9999="806.30,0,806.01,806.30,815.97,802.60,15:02:12,812.66,812.10,333196,500.00,30.00,2026-12-09,沪金99";
var hq_str_sh518880="黄金ETF华安,7.660,7.720,7.655,7.707,7.622,7.654,7.655,468879123,3591792744.000,173000,7.654,259300,7.653,211600,7.652,60400,7.651,422500,7.650,2065000,7.655,250400,7.656,498600,7.657,245400,7.658,103500,7.659,2026-12-09,15:00:01,00,";
var hq_str_rt_hk01818="ZHAOJIN MINING,招金矿业,16.700,16.950,16.930,16.460,16.730,-0.220,-1.298,16.720,16.730,145290224.590,8697923,15.693,0.000,42.139,13.640,2026/12/09,15:02:15,30|3,N|Y|Y,0.000|0.000|0.000,0|||0.000|0.000|0.000, |0,Y";`;

test("sina payload → quotes for every wanted family", () => {
  const quotes = quotesFromSinaText(SYMBOLS, SINA_TEXT);
  const byKey = Object.fromEntries(quotes.map((q) => [q.symbol, q]));
  assert.equal(byKey.XAUUSD?.price, 3634.71);
  assert.equal(byKey.XAUUSD?.previousClose, 3626.59);
  assert.equal(byKey.XAUUSD?.open, 3628.57);
  assert.equal(byKey.XAUUSD?.high, 3642.99);
  assert.equal(byKey.XAUUSD?.low, 3587.44);
  assert.equal(byKey.XAUUSD?.quoteAt.toISOString(), new Date("2026-12-01T14:21:00+08:00").toISOString());
  assert.equal(byKey.GC?.price, 3661.396);
  assert.equal(byKey.XAGUSD?.price, 45.39);
  assert.equal(byKey.XAGUSD?.previousClose, 45.9);
  assert.equal(byKey.XAGUSD?.quoteAt.toISOString(), new Date("2026-12-04T10:13:00+08:00").toISOString());
  assert.equal(byKey.DXY?.price, 104.4056);
  assert.equal(byKey.DXY?.previousClose, 104.4323);
  assert.equal(byKey.USDCNY?.price, 6.6526);
  // The SHFE future prices off the previous settlement, the basis COMEX uses; the SGE spot and the
  // A-share ETF read like Eastmoney's answers; the HK line's slashes still make a Beijing stamp.
  assert.equal(byKey.AU0?.price, 808.2);
  assert.equal(byKey.AU0?.previousClose, 810.72);
  assert.equal(byKey.AU0?.quoteAt.toISOString(), new Date("2026-12-09T15:00:00+08:00").toISOString());
  assert.equal(byKey.AU9999?.price, 806.3);
  assert.equal(byKey.AU9999?.previousClose, 812.66);
  assert.equal(byKey.AU9999?.open, 812.1);
  assert.equal(byKey["518880"]?.price, 7.655);
  assert.equal(byKey["518880"]?.previousClose, 7.72);
  assert.equal(byKey["518880"]?.high, 7.707);
  assert.equal(byKey["518880"]?.quoteAt.toISOString(), new Date("2026-12-09T15:00:00+08:00").toISOString());
  assert.equal(byKey["01818"]?.price, 16.73);
  assert.equal(byKey["01818"]?.previousClose, 16.95);
  // All clocks are minute-resolution, like the other families'.
  assert.equal(byKey["01818"]?.quoteAt.toISOString(), new Date("2026-12-09T15:02:00+08:00").toISOString());
  // Symbols Sina does not carry stay out; every quote names its source.
  assert.ok(!byKey.US10Y);
  for (const q of quotes) assert.equal(q.sourceName, "新浪财经");
});

test("every followed symbol but the US 10Y has a Sina code to fall back on; the yield's fallback is Eastmoney's K-line host", () => {
  assert.deepEqual(SYMBOLS.filter((s) => !s.sinaCodes?.length).map((s) => s.key), ["US10Y"]);
  // Read off the K-line host when the quote host refuses, it needs the Eastmoney code and the fast poll.
  assert.ok(symbolDef("US10Y")!.eastSecid);
  assert.ok(FAST_SYMBOLS.some((s) => s.key === "US10Y"));
  // Probed live on 2026-12-09; the SHFE and SGE codes differ from the symbol keys.
  const codes = Object.fromEntries(SYMBOLS.map((s) => [s.key, s.sinaCodes?.[0]]));
  assert.equal(codes.AU0, "nf_AU0");
  assert.equal(codes.AU9999, "gds_AU9999");
  for (const key of EQUITY_SYMBOLS) assert.ok(codes[key]?.endsWith(key), `${key}'s Sina code names it: ${codes[key]}`);
  // The minute poll's own batch: Sina carries every non-equity symbol, the dollar/yuan among them
  // (it has no Eastmoney code — dropping it here once cost the poll a false failure on a live day).
  assert.deepEqual(SINA_FAST.map((s) => s.key), ["XAUUSD", "GC", "XAGUSD", "AU0", "AU9999", "DXY", "USDCNY"]);
});

test("eastmoney fixed-point quotes scale by f59", () => {
  const gc = quoteFromEastData(symbolDef("GC")!, { f43: 36574, f44: 36694, f45: 36131, f46: 36530, f57: "GC00Y", f58: "COMEX黄金", f59: 1, f60: 36658, f86: 1796105484 })!;
  assert.equal(gc.price, 3657.4);
  assert.equal(gc.previousClose, 3665.8);
  assert.equal(gc.open, 3653);
  assert.equal(gc.quoteAt.toISOString(), new Date(1796105484 * 1000).toISOString());
  const au = quoteFromEastData(symbolDef("AU0")!, { f43: 77996, f59: 2, f60: 78570 })!;
  assert.equal(au.price, 779.96);
  // Eastmoney's f60 is the previous close, a basis the SHFE future never mixes in (settlement only).
  assert.equal(au.previousClose, null);
  const us10y = quoteFromEastData(symbolDef("US10Y")!, { f43: 49836, f59: 4, f60: 49555 })!;
  assert.equal(us10y.price, 4.9836);
  assert.equal(quoteFromEastData(symbolDef("GC")!, { f43: 0, f59: 1 }), null);
});

test("eastmoney klines parse dates, OHLCV and Beijing stamps", () => {
  const intraday = candlesFromEastKlines("GC", "1m", ["2026-12-01 07:01,3654.4,3654.9,3655.2,3650.2,94"]);
  assert.equal(intraday[0]!.close, 3654.9);
  assert.equal(intraday[0]!.ts.toISOString(), new Date("2026-12-01T07:01:00+08:00").toISOString());
  assert.equal(intraday[0]!.volume, 94);
  const daily = candlesFromEastKlines("GC", "1d", ["2026-11-25,3559.3,3588.4,3588.9,3425.2,121726", "bad,row"]);
  assert.equal(daily.length, 1);
  assert.equal(daily[0]!.open, 3559.3);
  assert.equal(daily[0]!.high, 3588.9);
  assert.equal(daily[0]!.ts.toISOString(), new Date("2026-11-25T00:00:00+08:00").toISOString());
});

test("eastmoney's K-line host stands in for its quote host: the newest minute bar's close at its minute, the day's figures off the day's row", () => {
  const days = candlesFromEastKlines("US10Y", "1d", ["2026-12-16,4.8372,4.9090,4.9130,4.8194", "2026-12-17,4.9090,4.9954,4.9974,4.9030", "2026-12-18,4.9954,4.9954,4.9954,4.9954"]);
  const minute = (row: string) => candlesFromEastKlines("US10Y", "1m", [row])[0]!;
  // 07:53 on the 18th lies in the 18th's session: that row is the day, the close before it the previous close.
  const morning = quoteFromEastBars("US10Y", minute("2026-12-18 07:53,4.9954,4.9954,4.9954,4.9954,0"), days.slice(-2));
  assert.equal(morning.price, 4.9954);
  assert.equal(morning.quoteAt.toISOString(), new Date("2026-12-17T23:53:00Z").toISOString());
  assert.deepEqual([morning.open, morning.high, morning.low, morning.previousClose], [4.9954, 4.9954, 4.9954, 4.9954]);
  // 05:59 on the 18th still lies in the 17th's session, which runs to 06:15.
  const night = quoteFromEastBars("US10Y", minute("2026-12-18 05:59,4.99,4.99,4.99,4.99,0"), days);
  assert.deepEqual([night.price, night.open, night.high, night.low, night.previousClose], [4.99, 4.9090, 4.9974, 4.9030, 4.9090]);
  assert.equal(quoteFromEastBars("US10Y", minute("2026-12-18 07:53,4.9954,4.9954,4.9954,4.9954,0"), days.slice(1, 2)).previousClose, null, "no row before the day's");
  // Day rows that did not answer leave the price and its minute; the SHFE future never takes a previous close here.
  const bare = quoteFromEastBars("AU0", candlesFromEastKlines("AU0", "1m", ["2026-12-18 07:53,793.5,793.6,793.7,793.4,10"])[0]!, []);
  assert.deepEqual([bare.price, bare.open, bare.high, bare.low, bare.previousClose], [793.6, null, null, null, null]);
  assert.equal(quoteFromEastBars("AU0", candlesFromEastKlines("AU0", "1m", ["2026-12-18 07:53,793.5,793.6,793.7,793.4,10"])[0]!, days).previousClose, null);
});

test("the equities stay off the fast poll and out of the candles; silver is polled and charted like gold", () => {
  for (const key of EQUITY_SYMBOLS) {
    assert.ok(symbolDef(key)!.eastSecid, `${key} needs an Eastmoney code for its own poll`);
    assert.ok(!CANDLE_SYMBOLS.includes(key), `${key} has no candles or signals`);
  }
  assert.ok(CANDLE_SYMBOLS.includes("XAUUSD") && CANDLE_SYMBOLS.includes("XAGUSD"));
  assert.deepEqual(ETF_SYMBOLS.map((s) => s.key), EQUITY_SYMBOLS.filter((k) => symbolDef(k)!.role === "etf"));
});

test("the equities' poll keeps to the A-share and Hong Kong trading hours, Beijing time", () => {
  const at = (iso: string) => new Date(iso);
  assert.ok(asiaEquitiesOpen(at("2026-12-04T02:00:00Z")), "10:00 on a Friday");
  assert.ok(asiaEquitiesOpen(at("2026-12-04T04:00:00Z")), "12:00: Hong Kong's morning is closing, A-shares at lunch");
  assert.ok(!asiaEquitiesOpen(at("2026-12-04T00:30:00Z")), "08:30, before the open");
  assert.ok(!asiaEquitiesOpen(at("2026-12-04T09:00:00Z")), "17:00, both boards closed");
  assert.ok(!asiaEquitiesOpen(at("2026-12-05T02:00:00Z")), "Saturday");
});

const INPUT = {
  symbol: "XAUUSD", symbolName: "伦敦金现", unit: "美元/盎司",
  advisoryTitle: "伦敦金现突破20日高点 4000.00", advisoryBody: "伦敦金现报 4005.00，站上20日高点。",
  direction: "up", price: 4005.5, changePercent: 1.2,
  resistance: [{ price: 4050, kind: "整数关口" }], support: [{ price: 3980.25, kind: "5日均线" }],
  stance: { word: "偏多", reasons: ["价格在 20 日均线上方"] },
  recentNews: [],
};

test("comment guard: numbers must be on the allow-list, trade words are banned", () => {
  const allowed = allowedNumbers(INPUT);
  assert.ok(grounded("金价报 4005.50，上方关注整数关口 4050。", allowed));
  assert.ok(grounded("金价较昨收 +1.20%。", allowed));
  assert.ok(!grounded("金价报 4005.50，下一站 4100。", allowed)); // 4100 is not on the list
  assert.ok(!grounded("涨了 7%。", allowed)); // 7 was never allowed here
  assert.ok(commentUsable("金价报 4005.50，上方关注 4050，下方关注 3980.25。", allowed));
  assert.ok(!commentUsable("建议在 4005.50 买入，止损 3980。", allowed));
  assert.ok(!commentUsable("目标价 4050。", allowed));
});

test("comment guard: a fall written with its word is the same number as with its sign", () => {
  const allowed = allowedNumbers({ ...INPUT, changePercent: -1.32 });
  assert.ok(grounded("金价较昨收下跌 1.32%。", allowed));
  assert.ok(grounded("金价较昨收 -1.32%。", allowed));
  assert.ok(!grounded("金价较昨收下跌 1.23%。", allowed));
});

test("comment guard: figures the inputs themselves carry may be repeated", () => {
  // The model repeating the signal's own "0.15 倍 ATR" or a headline's month is not an invention.
  const allowed = allowedNumbers({
    ...INPUT,
    advisoryBody: "伦敦金现报 4005.00，站上20日高点超过 0.15 倍 ATR。",
    recentNews: ["美国11月ADP新增7.6万人低于预期"],
  });
  assert.ok(grounded("突破幅度超过0.15倍ATR。", allowed));
  assert.ok(grounded("美国11月ADP新增7.6万人低于预期。", allowed));
  assert.ok(!grounded("站上20日高点，下一站 4100。", allowed));
});

test("fallback comment: a broken level becomes support and is never named as overhead", () => {
  const text = fallbackComment({
    ...INPUT, rule: "breakout", level: 4000,
    resistance: [{ price: 4000, kind: "20日高点" }, { price: 4050, kind: "整数关口" }],
  });
  assert.ok(text.includes("突破的 4000.00 转为近端支撑。"));
  assert.ok(text.includes("上方关注整数关口 4050.00。"));
  assert.ok(!text.includes("上方关注20日高点 4000.00"));
  // A macro signal leads with its own sentence, not with the tape.
  const macro = fallbackComment({
    ...INPUT, rule: "real_yield_jump", level: null,
    advisoryTitle: "10年实际利率单日上行 10bp", advisoryBody: "实际利率收于 2.88%（+10bp）。",
  });
  assert.ok(macro.startsWith("实际利率收于 2.88%（+10bp）。"));
});

test("an over-long comment is cut at its last full sentence, not thrown away", () => {
  const sentence = "金价站上整数关口，常见的技术含义是该位转为近端支撑。";
  const long = sentence.repeat(20);
  const clipped = clipComment(long);
  assert.ok(clipped.length <= 400);
  assert.ok(clipped.endsWith("。"));
  assert.ok(long.startsWith(clipped), "kept text is the start of the model's text, whole sentences only");
  // No sentence end inside the limit: cut where the limit is, and say so.
  const runaway = clipComment("字".repeat(600));
  assert.equal(runaway.length, 400);
  assert.ok(runaway.endsWith("…"));
  assert.equal(clipComment("短评。"), "短评。");
});
