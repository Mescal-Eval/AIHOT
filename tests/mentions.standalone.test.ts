// Names in the site's own text (a summary, an event's overview, a report's paragraphs) link to the page
// about them: a topic page, an instrument's or a report's page. Only the first mention on a page links, a
// longer name wins over a name inside it, and a Latin name must stand as a whole word.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkMentions, mentionedTargets, withoutSharedNames, type MentionRun, type MentionTarget } from "@aihot/contracts/mentions";

const targets: MentionTarget[] = [
  { href: "/instruments/etf", names: ["iShares 黄金ETF"] },
  { href: "/topics/blackrock", names: ["贝莱德", "iShares"] },
  { href: "/instruments/au-td", names: ["Au99.99"] },
  { href: "/topics/lbma", names: ["LBMA"] },
  { href: "/instruments/gold-fix", names: ["London Gold Fix"] },
  { href: "/instruments/xau", names: ["XAU USD"] },
  { href: "/instruments/au9999", names: ["au9999"] },
  { href: "/instruments/spot", names: ["XAU Spot"] },
  { href: "/topics/federal-reserve", names: ["美联储", "Fed"] },
  { href: "/topics/sge", names: ["上金所"] },
  { href: "/reports/gdt", names: ["Gold Demand Trends 2026"] },
];

/** The linked runs of each text as "[name→href]" between plain strings. */
const show = (runs: MentionRun[][]) => runs.map((r) => r.map((x) => (typeof x === "string" ? x : `[${x.text}→${x.href}]`)).join(""));

test("the longest name wins, and only the first mention of each page links", () => {
  assert.deepEqual(show(linkMentions(["贝莱德发布 iShares 黄金ETF，iShares 用户可以直接用。", "iShares 黄金ETF 比 Au99.99 贵。"], targets)), [
    "[贝莱德→/topics/blackrock]发布 [iShares 黄金ETF→/instruments/etf]，iShares 用户可以直接用。",
    "iShares 黄金ETF 比 [Au99.99→/instruments/au-td] 贵。",
  ]);
});

test("a Latin name stands as a whole word; a Chinese one needs no boundary", () => {
  assert.deepEqual(show(linkMentions(["Au99.995 和 Au99.99-T+D 不是 Fedspeak 里的 Fed，Gold Demand Trends 2026Q3 也不是。上金所发布新数据。"], targets)), [
    "Au99.995 和 Au99.99-T+D 不是 Fedspeak 里的 [Fed→/topics/federal-reserve]，Gold Demand Trends 2026Q3 也不是。[上金所→/topics/sge]发布新数据。",
  ]);
});

test("a name followed by a Latin word is the start of a longer name and does not link", () => {
  assert.deepEqual(show(linkMentions(["iShares Gold 和 Au99.99 Pro 更新，Au99.99 和 iShares 都在"], targets)), [
    "iShares Gold 和 Au99.99 Pro 更新，[Au99.99→/instruments/au-td] 和 [iShares→/topics/blackrock] 都在",
  ]);
  assert.deepEqual(show(linkMentions(["上金所 Au99.99 合作，上金所iAu99.99"], targets)), ["上金所 [Au99.99→/instruments/au-td] 合作，上金所iAu99.99"]);
  // A shorter name inside the longer one is part of it too, and its page still links at its next mention.
  const wgc = [{ href: "/topics/wgc", names: ["世界黄金协会", "黄金协会", "金协"] }, { href: "/reports/gdt-q", names: ["Gold Demand Trends 2026"] }];
  assert.deepEqual(show(linkMentions(["世界黄金协会 Gold Demand Trends 2026 发布，黄金协会 Gold Demand Trends 2026 上线，世界黄金协会说"], wgc)), [
    "世界黄金协会 [Gold Demand Trends 2026→/reports/gdt-q] 发布，黄金协会 Gold Demand Trends 2026 上线，[世界黄金协会→/topics/wgc]说",
  ]);
});

test("spaces and hyphens inside a name may differ from how the text writes it", () => {
  assert.deepEqual(show(linkMentions(["London-Gold-Fix 对比 XAUUSD 和 AU9999"], targets)), [
    "[London-Gold-Fix→/instruments/gold-fix] 对比 [XAUUSD→/instruments/xau] 和 [AU9999→/instruments/au9999]",
  ]);
});

test("a name without a version number must match its case exactly", () => {
  assert.deepEqual(show(linkMentions(["use the xau spot；XAU Spot 上线"], targets)), ["use the xau spot；[XAU Spot→/instruments/spot] 上线"]);
});

test("a text links at most `perText` names; a name it has no room for links at its next mention", () => {
  assert.deepEqual(show(linkMentions(["LBMA、贝莱德、Fed 和上金所", "LBMA 和上金所"], targets, 2)), [
    "[LBMA→/topics/lbma]、[贝莱德→/topics/blackrock]、Fed 和上金所",
    "LBMA 和[上金所→/topics/sge]",
  ]);
});

test("an address in the text is one link, short as X shows it, and no name inside it links", () => {
  const withSite = [...targets, { href: "/instruments/wgc", names: ["gold.org"] }];
  assert.deepEqual(show(linkMentions(["过去 6 个月，https://gold.org 的用量增长 20 倍，gold.org 领先。", "见 https://www.lbma.org.uk/research/gold-discount-rates。"], withSite)), [
    "过去 6 个月，[gold.org→https://gold.org] 的用量增长 20 倍，[gold.org→/instruments/wgc] 领先。",
    `见 [${"lbma.org.uk/research/gold-discount-rates".slice(0, 29)}…→https://www.lbma.org.uk/research/gold-discount-rates]。`,
  ]);
});

test("missing texts keep their place", () => {
  assert.deepEqual(show(linkMentions([null, "LBMA", undefined], targets)), ["", "[LBMA→/topics/lbma]", ""]);
});

test("a name two pages claim links to neither, but a shorter name inside it does not link there either", () => {
  const shared = withoutSharedNames([
    { href: "/reports/a", names: ["Fix", "Fix Auction 1.3"] },
    { href: "/topics/lbma", names: ["LBMA", "fix"] },
  ]);
  assert.deepEqual(shared, [
    { href: "/reports/a", names: ["Fix Auction 1.3"] },
    { href: "/topics/lbma", names: ["LBMA"] },
    { href: null, names: ["Fix", "fix"] },
  ]);
  const wgc = withoutSharedNames([{ href: "/a", names: ["世界黄金协会"] }, { href: "/b", names: ["世界黄金协会"] }, { href: "/c", names: ["金协"] }]);
  assert.deepEqual(show(linkMentions(["世界黄金协会发布，金协说"], wgc)), ["世界黄金协会发布，[金协→/c]说"]);
});

test("a page is sent only the targets its texts name, with the names it found", () => {
  assert.deepEqual(mentionedTargets(["iShares 黄金ETF 发布，贝莱德 说"], targets), [
    { href: "/instruments/etf", names: ["iShares 黄金ETF"] },
    { href: "/topics/blackrock", names: ["贝莱德"] },
  ]);
});

// The api sends a page only the targets its texts name (mentionedTargets); the page links with those.
// A name that holds its place without linking ("世界黄金协会" before an English name) must reach the page too,
// or the page links the shorter name inside it.
test("a page linking with the targets sent for it links exactly as with the whole list", () => {
  const all = [...targets, { href: "/topics/wgc", names: ["世界黄金协会", "黄金协会", "金协"] }];
  const pages = [
    ["世界黄金协会 Gold Demand Trends 2026 发布，金协说"],
    ["黄金协会 Gold Demand Trends 2026 上线", "世界黄金协会说 iShares Gold 和 Au99.99 Pro 更新，Au99.99 和 iShares 都在"],
    ["Au99.995 和 Au99.99-T+D 不是 Fedspeak 里的 Fed，Gold Demand Trends 2026Q3 也不是。"],
  ];
  for (const texts of pages) assert.deepEqual(show(linkMentions(texts, mentionedTargets(texts, all))), show(linkMentions(texts, all)), texts[0]);
  assert.deepEqual(show(linkMentions(pages[0], mentionedTargets(pages[0], all))), ["世界黄金协会 [Gold Demand Trends 2026→/reports/gdt] 发布，[金协→/topics/wgc]说"]);
});
