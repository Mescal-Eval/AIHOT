// Topic pages: which articles a topic takes, and their counts.
// Written before the code, from the ways it can go wrong:
// - an institution topic takes an article about another institution that only mentions it (several subjects,
//   its name nowhere in the title), or drops one about it whose title names it in English, in another
//   case, next to Chinese text, or only by a product (it is the article's only subject);
// - a Latin name matches inside another word ("Tethering" is not Tether); a headline naming an institution
//   that is not a subject of the article gets in;
// - a market-direction topic stops taking its tags;
// - withdrawn or not yet released articles appear in a list or a count;
// - an article or story page names a topic its reports do not belong to;
// - an article page cannot tell which of its tags are a topic's own, so they link to filtered lists;
// - a topic without content has no page, or an unknown slug or a page past the end has one.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { TOPICS, loadTopicPage, listTopicSummaries, topicsOfStory } from "@aihot/backend/publication/topics";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const OFFICIAL = `test-topics-official-${T}`;
const MEDIA = `test-topics-media-${T}`;
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${OFFICIAL}, 'Official', 'rss', 'T1', 'editorial', '2100-01-01'),
    (${MEDIA}, 'Media', 'rss', 'T2', 'editorial', '2100-01-01')`;
});
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
interface Report {
  source?: string;
  at: Date;
  title: string;
  originalTitle?: string;
  subjects?: string[];
  tags?: string[];
  score?: number;
  selected?: boolean;
  fact?: number;
  category?: string;
}

/** A published report; `fact` links it to a fact before publishing, as grouping would. */
async function report(r: Report): Promise<string> {
  n += 1;
  const { articleId } = await upsertMaterial({
    sourceId: r.source ?? MEDIA, url: `https://example.com/topics-${T}-${n}`, title: r.originalTitle ?? r.title, bodyText: "body", bodyHtml: "<p>body</p>", bodyStatus: "ok", via: "fetch", publishedAt: r.at,
  });
  await sql`UPDATE articles SET discovered_at = ${r.at}, timeline_at = ${r.at}, grouped_at = now() WHERE id = ${articleId}`;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, subjects, tags)
            VALUES (${articleId}, 1, 'rule', 'pass', ${r.category ?? "macro"}, ${r.title}, ${`摘要 ${n}`}, ${r.score ?? 80}, ${r.selected ?? true}, ${r.subjects ?? []}, ${[r.category === "markets" ? "市场异动" : r.category === "commodities" ? "大宗商品" : r.category === "metals" ? "贵金属" : r.category === "crypto" ? "加密货币" : r.category === "analysis" ? "观点/分析" : "数据发布", ...(r.tags ?? [])]})`;
  if (r.fact) await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${r.fact}, ${articleId}, 'report')`;
  await publishArticle(articleId, { releasedAt: new Date(r.at.getTime() + 60_000) });
  return articleId;
}

async function story(title: string): Promise<{ id: number; publicId: string }> {
  const publicId = randomUUID();
  const [s] = await sql<{ id: number }[]>`INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${title}, now(), now()) RETURNING id`;
  return { id: s!.id, publicId };
}

async function fact(storyId: number | null, title: string): Promise<number> {
  const [f] = await sql<{ id: number }[]>`INSERT INTO facts (public_id, story_id, title) VALUES (${`f-${T}-${randomUUID()}`}, ${storyId}, ${title}) RETURNING id`;
  return f!.id;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
const ids = (items: Array<{ id: string }>) => items.map((i) => i.id);
const page = async (slug: string, p = 1) => {
  const data = await loadTopicPage(slug, p, new Date());
  assert.ok(data, `${slug} page ${p}`);
  return data;
};
/** Every article of a topic, over all its pages. */
async function members(slug: string): Promise<string[]> {
  const first = await page(slug);
  const out = ids(first.items);
  for (let p = 2; p <= first.pageCount; p++) out.push(...ids((await page(slug, p)).items));
  return out;
}

test("an institution topic takes the articles about it, not the ones that only mention it", async () => {
  const about = await report({ at: hoursAgo(30), title: `Coinbase 上线新托管服务 ${T}`, subjects: ["coinbase"] });
  const product = await report({ at: hoursAgo(31), title: `Coinbase 钱包新功能上线 ${T}`, subjects: ["coinbase"] });
  const english = await report({ at: hoursAgo(32), title: `推出质押新品 ${T}`, originalTitle: `Coinbase launches a staking product ${T}`, subjects: ["coinbase", "binance"] });
  const subpoena = await report({ at: hoursAgo(33), title: `SEC 向币安发出传票 ${T}`, subjects: ["binance", "coinbase", "imf"] });
  const lowerCase = await report({ at: hoursAgo(34), title: `binance 公布新的储备报告 ${T}`, subjects: ["binance", "coinbase"] });
  const pact = await report({ at: hoursAgo(35), title: `二十余家机构签署稳定币协议 ${T}`, subjects: ["binance", "coinbase", "federal-reserve"] });
  const metadata = await report({ at: hoursAgo(36), title: `Tethering 标准发布，币安参与 ${T}`, subjects: ["tether", "binance"] });
  const adjacent = await report({ at: hoursAgo(37), title: `发布Tether的储备报告 ${T}`, subjects: ["tether", "binance"] });
  const headline = await report({ at: hoursAgo(38), title: `Coinbase 被一篇盘点提到 ${T}`, subjects: ["federal-reserve"] });
  const agent = await report({ at: hoursAgo(39), title: `金价突破前高 ${T}`, tags: ["黄金"] });

  const coinbase = await members("coinbase");
  for (const id of [about, product, english]) assert.ok(coinbase.includes(id), "about Coinbase");
  for (const id of [subpoena, lowerCase, pact, headline]) assert.ok(!coinbase.includes(id), "only mentions Coinbase");
  const binance = await members("binance");
  for (const id of [subpoena, lowerCase, metadata]) assert.ok(binance.includes(id), "about 币安");
  for (const id of [english, pact]) assert.ok(!binance.includes(id), "only mentions 币安");
  const tether = await members("tether");
  assert.ok(tether.includes(adjacent), "Tether next to Chinese text");
  assert.ok(!tether.includes(metadata), "Tethering is not Tether");
  assert.ok((await members("gold")).includes(agent), "a market direction takes its tag");

  // The article page names the topics it belongs to.
  const topicsOf = async (id: string) => {
    const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
    return (JSON.parse(res.body) as { topics: Array<{ slug: string }> }).topics.map((t) => t.slug);
  };
  assert.deepEqual(await topicsOf(about), ["coinbase", "data-releases"]);
  assert.deepEqual(await topicsOf(subpoena), ["binance", "data-releases"]);
  assert.deepEqual(await topicsOf(pact), ["data-releases"]);
  assert.deepEqual(await topicsOf(agent), ["gold", "data-releases"]);
});

test("an article page says which of its tags are a topic's own", async () => {
  // A direction's or a form's tags, and the tag cards show for an institution (its subject tag is never shown).
  const id = await report({ at: hoursAgo(3), title: `Coinbase 公布储备新框架 ${T}`, subjects: ["coinbase", "binance"], tags: ["黄金", "加密监管", "Coinbase", "币安", "合规"] });
  const res = await app.inject({ method: "GET", url: `/api/site/items/${id}` });
  const body = JSON.parse(res.body) as { tags: string[]; tagTopics: Record<string, string>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.tags, ["数据发布", "黄金", "加密监管", "Coinbase", "币安", "合规"]);
  assert.deepEqual(body.tagTopics, { "数据发布": "data-releases", "黄金": "gold", "加密监管": "crypto-regulation", Coinbase: "coinbase", 币安: "binance" });
  // The institution its title does not name is a topic of the tag, not of the article.
  assert.deepEqual(body.topics.map((t) => t.slug), ["coinbase", "gold", "crypto-regulation", "data-releases"]);
});

test("renaming an institution topic keeps its old full name usable for search", async () => {
  const id = await report({at: hoursAgo(2), title: `MicroStrategy 增持比特币 ${T}`, subjects: ['strategy'], selected: false});
  for (const query of ['MicroStrategy', 'MSTR']) {
    const res = await app.inject({method: 'GET', url: `/api/site/pool?q=${encodeURIComponent(query)}`});
    assert.equal(res.statusCode, 200);
    assert.ok(ids(JSON.parse(res.body).items).includes(id), 'full institution names must still find subject-tagged reports');
  }
});

test("a story page names the topics of its reports", async () => {
  const launch = await story(`黄金 ETF 资金流创新高 ${T}`);
  await report({ source: OFFICIAL, at: hoursAgo(26), title: `黄金 ETF 资金流创新高 ${T}`, tags: ["黄金"], fact: await fact(launch.id, "资金流创新高") });
  assert.deepEqual(await topicsOfStory(launch.id), [{ slug: "gold", name: "黄金" }, { slug: "data-releases", name: "数据发布" }]);
});

test("withdrawn articles stay out of lists and counts", async () => {
  const kept = await report({ at: hoursAgo(5), title: `Strategy 增持比特币 ${T}`, subjects: ["strategy"] });
  const withdrawn = await report({ at: hoursAgo(4), title: `Strategy 撤回的消息 ${T}`, subjects: ["strategy"] });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${withdrawn}`;

  const data = await page("strategy");
  assert.deepEqual(ids(data.items), [kept]);
  assert.equal(data.topic.total, 1);
  const summary = (await listTopicSummaries()).topics.find((t) => t.slug === "strategy")!;
  assert.equal(summary.latest?.title, `Strategy 增持比特币 ${T}`, "the index shows the newest public article");
});

test("every topic has a page; unknown topics and pages past the end have none", async () => {
  const empty = await page("fx");
  assert.equal(empty.topic.indexable, false, "a topic without content is not indexed");
  assert.deepEqual(empty.items, []);
  assert.equal(await loadTopicPage("not-a-topic", 1, new Date()), null);
  assert.equal(await loadTopicPage("fx", 2, new Date()), null);
  const index = await app.inject({ method: "GET", url: "/api/site/topics" });
  const body = JSON.parse(index.body) as { groups: Array<{ key: string }>; topics: Array<{ slug: string }> };
  assert.deepEqual(body.groups.map((g) => g.key), ["company", "field", "genre"]);
  assert.deepEqual(body.topics.map((t) => t.slug).sort(), TOPICS.map((t) => t.slug).sort(), "the index lists every topic");
});
