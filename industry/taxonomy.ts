// 这个行业的分类体系：类别、标签词表、机构（主体）名录，以及防止张冠李戴的身份词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 换行业时：类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题（几个类别可以共用一节，按这里的顺序排）；guide 告诉结构抽取模型这一类收什么、
 * 和相邻类别的边界在哪（总的归类原则写在 prompts/structure.md 里）。
 * commentary 标出评论类（分析、观点）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节（没有就放最后一节）。
 * tagColor 是飞书推送卡片里跟在标题后面的这一类小标签的颜色（飞书 text_tag 的颜色名）。
 * feedLabel 是分类 RSS 标题里的名字（不写就用 label）。公开接口、RSS 和 MCP 里要把一类并进另一类发布，写在站点设置里（site/site.ts 的 PUBLIC_CATEGORIES）。
 */
export const CATEGORIES = [
  { key: "macro", tagColor: "indigo", label: "宏观", feedLabel: "宏观与政策", section: "宏观与政策", guide: "央行利率决议、CPI/非农/GDP 等官方数据发布、财政与货币政策、监管动态和重要官员讲话。加息降息是央行决议，归这一类，不因提到金价归贵金属。" },
  { key: "metals", tagColor: "wathet", label: "贵金属", feedLabel: "贵金属", section: "贵金属", guide: "黄金、白银、铂钯金的市场行情与异动、央行购金、ETF 持仓、供需与矿业动态。金价银价的常规波动和创纪录异动都算；仅因美元走势提到的金价属于宏观，重心在贵金属本身才归这一类。" },
  { key: "commodities", tagColor: "orange", label: "大宗商品", feedLabel: "大宗商品", section: "大宗商品", guide: "原油、天然气、铜、铁矿石、农产品等大宗商品的行情、OPEC+ 产量决定、供需与库存变化。黄金白银不在这里（归贵金属），原油逐日小波动没有信息量时归这里。" },
  { key: "crypto", tagColor: "turquoise", label: "加密货币", feedLabel: "加密货币", section: "加密货币", guide: "比特币、以太坊、稳定币的行情与大事，加密交易所、项目方、矿业的动态，以及各国对加密资产的监管与立法。区块链技术本身的研发也算；蹭热点的币圈营销不因提到比特币就归这里，看内容重心。" },
  { key: "markets", tagColor: "violet", label: "市场", feedLabel: "市场与机构", section: "市场与机构", guide: "股票、外汇、债券市场的整体表现与重大异动，投行、基金、交易所的经营大事、财报、人事与并购。个股分析和市场综述都算；只涉及加密资产的交易所动态归加密货币。" },
  { key: "analysis", tagColor: "purple", label: "解读", section: "观点与解读", guide: "重点是作者或机构的解释、判断、预测、复盘、研报观点或访谈内容，以及投资方法与指标科普。讨论市场不自动归市场，判断涨跌的预测没有新逻辑就是空泛观点；教程与科普也归这一类。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布（财经站是官方数据发布：利率决议、CPI、非农、GDP）：
 * 日报报头的“N 项数据发布”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string } | null = { category: "macro", tag: "数据发布", unit: "项数据发布" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["fed", "cpi", "gdp", "etf", "fomc", "ipo", "imf", "wti", "btc", "eth"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = ["data_release", "policy_regulation", "market_move", "institution_event", "analysis_opinion", "tutorial_explainer"] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "数据发布", "政策/监管", "贵金属", "大宗商品", "加密货币", "市场异动", "机构动态", "观点/分析", "教程/科普", "其他",
] as const;

/** 可选的主题标签。 */
export const TOPIC_TAGS = [
  "黄金", "白银", "原油", "铜", "美联储", "利率", "通胀", "汇率", "比特币", "以太坊", "稳定币", "ETF/基金",
  "央行购金", "地缘政治", "加密监管", "减半/矿业", "美股", "A股/中概",
] as const;

/** 可选的实体标签（央行、机构、平台）。 */
export const ENTITY_TAGS = ["美联储", "欧洲央行", "中国人民银行", "世界黄金协会", "高盛", "摩根大通", "贝莱德", "Coinbase", "币安", "Tether", "Strategy"] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  政策: "政策/监管", 监管: "政策/监管", 法规: "政策/监管", 立法: "政策/监管", 处罚: "政策/监管", 央行政策: "政策/监管",
  黄金: "贵金属", 金价: "贵金属", 白银: "贵金属", 银价: "贵金属", 购金: "贵金属", "央行购金": "贵金属",
  金矿: "贵金属", 铂金: "贵金属", 钯金: "贵金属", 金银: "贵金属", gold: "贵金属", silver: "贵金属",
  原油: "大宗商品", 石油: "大宗商品", opec: "大宗商品", 天然气: "大宗商品", 铁矿石: "大宗商品",
  农产品: "大宗商品", 大宗: "大宗商品", wti: "大宗商品", brent: "大宗商品", 布伦特: "大宗商品",
  比特币: "加密货币", btc: "加密货币", 以太坊: "加密货币", eth: "加密货币", 加密: "加密货币",
  虚拟货币: "加密货币", 数字货币: "加密货币", 稳定币: "加密货币", usdt: "加密货币", 数字资产: "加密货币", 币圈: "加密货币",
  行情: "市场异动", 暴涨: "市场异动", 暴跌: "市场异动", 大涨: "市场异动", 大跌: "市场异动", 新高: "市场异动", 新低: "市场异动", 破位: "市场异动",
  公司: "机构动态", 财报: "机构动态", 人事: "机构动态", 并购: "机构动态", 融资: "机构动态", 收购: "机构动态", 投行: "机构动态",
  观点: "观点/分析", 分析: "观点/分析", 研报: "观点/分析", 评论: "观点/分析", 解读: "观点/分析", 预测: "观点/分析", 判断: "观点/分析",
  教程: "教程/科普", 科普: "教程/科普", 入门: "教程/科普", 指南: "教程/科普", 方法: "教程/科普", 教学: "教程/科普",
  加息: "利率", 降息: "利率", 利率决议: "数据发布", 联储: "美联储", 美联储: "美联储",
};

// ── 央行、机构与主体 ─────────────────────────────────────────────────────────────────────

/**
 * 机构主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；orgNames 是这家机构发消息时开头用的组织名，
 * 在它自己的主题页上读者知道说的是谁，可以省去；otherNames 是机构的其他称呼（官方账号名、子品牌）。
 * 所有这些名字都用来认出说的是哪家机构，比如把事实的主体对到发布方。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  "federal-reserve": { name: "美联储", displayTag: "美联储", aliases: ["美联储", "Federal Reserve", "Fed", "FOMC", "鲍威尔", "Powell"], orgNames: ["Federal Reserve", "美联储", "FOMC", "Federal Open Market Committee", "鲍威尔", "Jerome Powell"], otherNames: ["Fed"] },
  ecb: { name: "欧洲央行", displayTag: "欧洲央行", aliases: ["欧洲央行", "European Central Bank", "ECB", "拉加德", "Lagarde"], orgNames: ["European Central Bank", "欧洲央行", "ECB", "拉加德", "Christine Lagarde"] },
  pboc: { name: "中国人民银行", displayTag: null, aliases: ["中国人民银行", "人民银行", "PBOC", "央行"], orgNames: ["中国人民银行", "人民银行", "PBOC"] },
  bls: { name: "美国劳工统计局", displayTag: null, aliases: ["美国劳工统计局", "BLS", "Bureau of Labor Statistics"], orgNames: ["Bureau of Labor Statistics", "BLS"] },
  imf: { name: "IMF 国际货币基金组织", displayTag: null, aliases: ["IMF", "国际货币基金组织"], orgNames: ["IMF", "国际货币基金组织", "International Monetary Fund"] },
  "world-gold-council": { name: "世界黄金协会", displayTag: "世界黄金协会", aliases: ["世界黄金协会", "World Gold Council", "WGC"], orgNames: ["World Gold Council", "世界黄金协会", "WGC"] },
  "goldman-sachs": { name: "高盛", displayTag: null, aliases: ["高盛", "Goldman Sachs"], orgNames: ["Goldman Sachs", "高盛"] },
  jpmorgan: { name: "摩根大通", displayTag: null, aliases: ["摩根大通", "JPMorgan", "J.P. Morgan", "摩根"], orgNames: ["JPMorgan", "摩根大通", "J.P. Morgan"] },
  blackrock: { name: "贝莱德", displayTag: null, aliases: ["贝莱德", "BlackRock", "iShares"], orgNames: ["BlackRock", "贝莱德"], otherNames: ["iShares"] },
  coinbase: { name: "Coinbase", displayTag: "Coinbase", aliases: ["Coinbase"], orgNames: ["Coinbase"], otherNames: ["Base"] },
  binance: { name: "币安", displayTag: "币安", aliases: ["币安", "Binance"], orgNames: ["Binance", "币安"] },
  tether: { name: "Tether", displayTag: null, aliases: ["Tether", "USDT", "泰达"], orgNames: ["Tether"] },
  strategy: { name: "Strategy", displayTag: null, aliases: ["Strategy", "MicroStrategy", "MSTR"], orgNames: ["Strategy", "MicroStrategy"], otherNames: ["MSTR"] },
};

/**
 * 身份词典：摘要和标题里出现的机构，必须在原文里也出现过，否则退回原标题、丢掉摘要（防止模型张冠李戴）。
 * 行业没有这个问题时可以留空数组。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "federal-reserve", name: "美联储", patterns: [/federal\s?reserve|美联储|\bfomc\b|\bfed\b|\bpowell\b|鲍威尔/i] },
  { id: "ecb", name: "欧洲央行", patterns: [/欧洲央行|\becb\b|european\scentral\sbank|拉加德|\blagarde\b/i] },
  { id: "pboc", name: "中国人民银行", patterns: [/中国人民银行|人民银行|\bpboc\b/i] },
  { id: "goldman-sachs", name: "高盛", patterns: [/高盛|goldman\s?sachs/i] },
  { id: "jpmorgan", name: "摩根大通", patterns: [/摩根大通|j\.?p\.?\s?morgan|jpmorgan/i] },
  { id: "blackrock", name: "贝莱德", patterns: [/贝莱德|blackrock/i] },
  { id: "world-gold-council", name: "世界黄金协会", patterns: [/世界黄金协会|world\s?gold\s?ouncil|\bwgc\b/i] },
  { id: "coinbase", name: "Coinbase", patterns: [/coinbase/i] },
  { id: "binance", name: "币安", patterns: [/币安|binance/i] },
  { id: "tether", name: "Tether", patterns: [/\btether\b|\busdt\b/i] },
  { id: "strategy", name: "Strategy / MicroStrategy", patterns: [/microstrategy|\bmstr\b/i] },
];

/** 这些域名上的文章，发布方就是对应的机构（托管平台与通讯社不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "federal-reserve", domains: ["federalreserve.gov"] },
  { entityId: "ecb", domains: ["ecb.europa.eu"] },
  { entityId: "pboc", domains: ["pbc.gov.cn"] },
  { entityId: "bls", domains: ["bls.gov"] },
  { entityId: "imf", domains: ["imf.org"] },
  { entityId: "world-gold-council", domains: ["gold.org"] },
  { entityId: "goldman-sachs", domains: ["goldmansachs.com"] },
  { entityId: "blackrock", domains: ["blackrock.com"] },
  { entityId: "coinbase", domains: ["coinbase.com"] },
  { entityId: "binance", domains: ["binance.com"] },
  { entityId: "tether", domains: ["tether.to"] },
  { entityId: "strategy", domains: ["strategy.com"] },
];

/** 原文里的这些写法也算提到了对应机构。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "federal-reserve", pattern: /\bFOMC['’]s?\b|\bFed['’]s\b|\bPowell['’]s?\b|鲍威尔(说|表示|称)/ },
];
