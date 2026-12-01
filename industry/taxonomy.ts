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
  { key: "price", tagColor: "wathet", label: "行情", feedLabel: "行情", section: "行情", guide: "黄金价格本身的走势与异动：伦敦金现（XAU）、COMEX 期金、沪金、Au99.99、上海金基准价的涨跌与关键点位，成交与持仓变化（COMEX 持仓、黄金 ETF 申赎、金银比）。判断重心在金价本身才归这里；金价因宏观数据波动、重心在数据本身的归宏观。" },
  { key: "macro", tagColor: "indigo", label: "宏观", feedLabel: "宏观与政策", section: "宏观与央行", guide: "驱动金价的宏观因素：美联储等央行的利率决议与货币政策，CPI/PCE/非农/GDP 等官方数据发布，美元指数、美债收益率的主线走势，财政政策与重要官员讲话。金价因此涨跌是结果，宏观本身是重心时归这里，不因提到金价归行情。" },
  { key: "reserves", tagColor: "turquoise", label: "央行与储备", feedLabel: "央行与储备", section: "宏观与央行", guide: "官方部门的黄金事务：各国央行购金与官方黄金储备数据，IMF、世界黄金协会的月度储备统计，上海黄金交易所与 LBMA 的规则、基准价和运营大事，黄金进出口政策与制裁措施。" },
  { key: "demand", tagColor: "orange", label: "需求与产业", feedLabel: "需求与产业", section: "供需与产业", guide: "黄金的实物供需：金饰与金条金币需求，科技与工业用金，回收金，矿产产量与矿山动态，金矿公司的产量、成本、并购与财报，采矿业的安全与环保事件。重心在供应、需求或产业本身归这里，不因公司提到金价归行情。" },
  { key: "views", tagColor: "violet", label: "机构观点", feedLabel: "机构观点", section: "观点与解读", guide: "机构和知名投资人对金价的判断被当作新闻来报道：投行上调或下调金价目标、基金经理的仓位与看法、策略师的展望与研报要点、大人物的公开表态。重点是有署名机构的新观点；只是综述已有观点或没有新论据的归解读。" },
  { key: "analysis", tagColor: "purple", label: "解读", section: "观点与解读", guide: "重点是作者或机构的解释、判断、预测、复盘、研报观点或访谈内容，以及投资方法与指标科普。讨论金价不自动归行情，判断涨跌的预测没有新逻辑就是空泛观点；教程与科普也归这一类。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布（黄金站是官方数据发布：利率决议、CPI、非农、GDP）：
 * 日报报头的“N 项数据发布”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string } | null = { category: "macro", tag: "数据发布", unit: "项数据发布" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["fed", "fomc", "cpi", "gdp", "nfp", "etf", "imf", "xau", "xauusd", "dxy", "comex", "lbma", "sge", "au9999"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = ["data_release", "policy_regulation", "market_move", "institution_event", "analysis_opinion", "tutorial_explainer"] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "数据发布", "政策/监管", "行情异动", "央行购金", "实物供需", "机构动态", "观点/分析", "教程/科普", "其他",
] as const;

/** 可选的主题标签。 */
export const TOPIC_TAGS = [
  "金价", "伦敦金", "黄金期货", "白银", "金银比", "黄金ETF", "央行购金", "官方储备", "美联储", "欧洲央行", "中国人民银行",
  "利率", "通胀", "汇率", "美元指数", "地缘政治", "金饰需求", "金条金币", "科技用金", "金矿供应", "回收金", "美股",
] as const;

/** 可选的实体标签（央行、机构、交易所）。 */
export const ENTITY_TAGS = ["美联储", "欧洲央行", "中国人民银行", "世界黄金协会", "上金所", "LBMA", "高盛", "摩根大通", "贝莱德"] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  政策: "政策/监管", 监管: "政策/监管", 法规: "政策/监管", 立法: "政策/监管", 处罚: "政策/监管", 央行政策: "政策/监管",
  黄金: "金价", 金价: "金价", 金: "金价", gold: "金价", xau: "金价", 伦敦金: "伦敦金", 现货黄金: "伦敦金",
  期金: "黄金期货", 黄金期货: "黄金期货", comex: "黄金期货", 纽约金: "黄金期货", 沪金: "黄金期货",
  白银: "白银", 银价: "白银", silver: "白银", 金银比: "金银比",
  etf: "黄金ETF", "黄金etf": "黄金ETF", spdr: "黄金ETF", gld: "黄金ETF", 申赎: "黄金ETF",
  购金: "央行购金", 央行买金: "央行购金", 储备: "官方储备", 黄金储备: "官方储备", 外汇储备: "官方储备",
  美联储: "美联储", 联储: "美联储", fed: "美联储", 欧洲央行: "欧洲央行", ecb: "欧洲央行",
  人民银行: "中国人民银行", pboc: "中国人民银行", 央行: "中国人民银行",
  上金所: "上金所", 上海黄金交易所: "上金所", sge: "上金所", 上海金: "上金所", au9999: "上金所",
  lbma: "LBMA", 伦敦金银市场协会: "LBMA",
  加息: "利率", 降息: "利率", 利率决议: "利率", 鹰派: "利率", 鸽派: "利率",
  通胀: "通胀", cpi: "通胀", pce: "通胀", 非农: "数据发布",
  汇率: "汇率", 美元指数: "美元指数", dxy: "美元指数", 美元: "美元指数",
  地缘: "地缘政治", 冲突: "地缘政治", 制裁: "地缘政治", 战争: "地缘政治",
  金饰: "金饰需求", 首饰: "金饰需求", 婚庆: "金饰需求", 金条: "金条金币", 金币: "金条金币",
  金矿: "金矿供应", 矿业: "金矿供应", 矿山: "金矿供应", 采矿: "金矿供应", 产量: "金矿供应",
  回收: "回收金", 再生金: "回收金",
  行情: "行情异动", 暴涨: "行情异动", 暴跌: "行情异动", 大涨: "行情异动", 大跌: "行情异动", 新高: "行情异动", 新低: "行情异动", 破位: "行情异动",
  公司: "机构动态", 财报: "机构动态", 人事: "机构动态", 并购: "机构动态", 融资: "机构动态", 收购: "机构动态", 投行: "机构动态",
  观点: "观点/分析", 分析: "观点/分析", 研报: "观点/分析", 评论: "观点/分析", 解读: "观点/分析", 预测: "观点/分析", 判断: "观点/分析",
  教程: "教程/科普", 科普: "教程/科普", 入门: "教程/科普", 指南: "教程/科普", 方法: "教程/科普", 教学: "教程/科普",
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
  sge: { name: "上海黄金交易所", displayTag: "上金所", aliases: ["上海黄金交易所", "上金所", "SGE", "上海金"], orgNames: ["Shanghai Gold Exchange", "上海黄金交易所", "SGE"] },
  lbma: { name: "伦敦金银市场协会", displayTag: "LBMA", aliases: ["伦敦金银市场协会", "LBMA", "伦敦金定盘价"], orgNames: ["London Bullion Market Association", "LBMA"] },
  "goldman-sachs": { name: "高盛", displayTag: null, aliases: ["高盛", "Goldman Sachs"], orgNames: ["Goldman Sachs", "高盛"] },
  jpmorgan: { name: "摩根大通", displayTag: null, aliases: ["摩根大通", "JPMorgan", "J.P. Morgan", "摩根"], orgNames: ["JPMorgan", "摩根大通", "J.P. Morgan"] },
  blackrock: { name: "贝莱德", displayTag: null, aliases: ["贝莱德", "BlackRock", "iShares"], orgNames: ["BlackRock", "贝莱德"], otherNames: ["iShares"] },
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
  { id: "world-gold-council", name: "世界黄金协会", patterns: [/世界黄金协会|world\s?gold\s?council|\bwgc\b/i] },
  { id: "sge", name: "上海黄金交易所", patterns: [/上海黄金交易所|上金所|\bsge\b/i] },
  { id: "lbma", name: "伦敦金银市场协会", patterns: [/伦敦金银市场协会|\blbma\b/i] },
];

/** 这些域名上的文章，发布方就是对应的机构（托管平台与通讯社不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "federal-reserve", domains: ["federalreserve.gov"] },
  { entityId: "ecb", domains: ["ecb.europa.eu"] },
  { entityId: "pboc", domains: ["pbc.gov.cn"] },
  { entityId: "bls", domains: ["bls.gov"] },
  { entityId: "imf", domains: ["imf.org"] },
  { entityId: "world-gold-council", domains: ["gold.org"] },
  { entityId: "sge", domains: ["sge.com.cn"] },
  { entityId: "lbma", domains: ["lbma.org.uk"] },
  { entityId: "goldman-sachs", domains: ["goldmansachs.com"] },
  { entityId: "blackrock", domains: ["blackrock.com"] },
];

/** 原文里的这些写法也算提到了对应机构。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "federal-reserve", pattern: /\bFOMC['’]s?\b|\bFed['’]s\b|\bPowell['’]s?\b|鲍威尔(说|表示|称)/ },
];
