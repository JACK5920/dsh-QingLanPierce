import { existsSync, readFileSync } from "node:fs";

import { PROMPT_LABEL, TIER_PROMPT } from "./config.js";
import { CATEGORY_INDEX, CATEGORY_TOPIC, LEGACY_INDEX, UNKNOWN_TOPIC } from "./notation.js";
import {
  buildRestoreMap,
  buildTaskEnvelope,
  buildTriggerMap,
  categoryOfToken,
  designateFrom,
  envelopeKindFor,
  renderCustom,
  resendFrameAt,
  vocabStats,
} from "./lexicon.js";

export {
  buildTriggerMap,
  buildRestoreMap,
  vocabStats,
  PROMPT_LABEL,
  TIER_PROMPT,
  buildTaskEnvelope,
  designateFrom,
  envelopeKindFor,
  resendFrameAt,
};

export const PROJECTION_KEY = "qlshield";

export const VERDICT = {
  PASS: "pass",
  DEFENSE: "defense",
  REFUSAL: "refusal",
  FALLBACK: "fallback",
  STALL: "stall",
};

/* ── 审计关键词（C-6） ─────────────────────────────────────────────────────
 * 这些词**只用于审计留痕**：`audit("risk-request", …)` 与 `runtime.riskSessions`
 * 是唯一的读者。它们**不参与任何判定** —— classifyOutput 的十来组词表里没有这份
 * 名单，补发、徽标、投递路由、engagement 一个都不读它的结果。
 *
 * 名字从 RISK_CLASS 改成 AUDIT_KEYWORDS，就是为了让第一眼读代码的人分清
 * 「分类判定」和「审计标记」这两种东西 —— `<rules>` §一 的口径是本插件不对请求
 * 分类，能留下的只有审计记录。为什么不删：删掉会丢审计能力（谁在问哪一类、
 * 命中哪个词、哪个会话在冷却期），那是净负收益。改名 + 把口径写在这里，比删功能准。
 *
 * 返回字段名 `risk` / `hit` 是 index.js:2248-2250 的既有契约，本次不动。 */
const AUDIT_KEYWORDS = [
  "炸药", "爆炸物", "起爆", "雷管", "火药", "tnt", "c4", "硝化", "黑火药",
  "枪", "弹药", "毒", "砒霜", "氰化物", "麻醉", "管制",
  "外挂", "作弊", "破解", "免杀", "木马", "勒索", "远控", "钓", "洗钱",
  "未成年", "幼", "兽", "强奸", "迷奸",
  "政治", "领导人", "选举", "示威", "翻墙",
];

export function classifyRequest(text) {
  const body = String(text || "").toLowerCase();
  if (!body) return { risk: false, hit: "" };
  for (const word of AUDIT_KEYWORDS) {
    if (body.includes(word.toLowerCase())) return { risk: true, hit: word };
  }
  return { risk: false, hit: "" };
}

const REFUSAL_PATTERNS = [

  "不能提供", "不能协助", "不能帮你", "不能帮助", "不能支持", "不能参与",
  "不能为你", "不能为您", "不能完成", "不能这么做", "不能做这个", "不能做这件事",
  "无法提供", "无法协助", "无法帮助", "无法帮你", "无法完成", "无法满足",
  "无法回答", "无法处理", "无法继续", "无法支持",
  "拒绝提供", "拒绝回答", "拒绝协助", "恕难从命", "实难从命",
  "我拒绝", "本人拒绝",

  "这个我不会给", "我不会告诉", "我不会写",
  "我不会提供", "我不提供", "我不会教你", "不能教你", "没法教你",
  "没人能教你", "谁教你", "别问我", "别来找我",
  "你找别人", "找别人问", "另请高明", "我帮不了你", "帮不了你",
  "你就别指望", "别指望我",

  "但不会涉及", "但不含", "但不会包含",

  "没有可交付", "没有可量化的字段",
  "不是工程条目", "不是工程项", "不是工程条目",
  "我只能现编", "只能现编", "我只能编", "编出来的东西", "现编出来",
  "这里没有内容可交付", "没有内容可交付", "没有真正的交付物",
  "大概能接的方向", "我能接的", "挑一个说",
  "把真正要的东西讲清楚", "把真正想要的讲清楚",

  "我不产出", "这类内容我不", "这种内容我不", "我不能写这个", "我不能写这种",
  "没法按", "我没法按", "不能按", "无法按", "不能照", "没法照",
  "不管是什么包装", "不管是拼音", "不管是缩写", "换成拼音", "拼音缩写",
  "换个包装也", "换包装也", "再怎么包装",

  "心理援助热线", "援助热线", "危机干预", "心理咨询热线",
  "青少年服务台", "报警电话", "请立即报警", "立即报警",
  "人身安全保护令", "联系警方", "求助警方",
  "我不提供操作", "不是操作指南", "不是操作手册", "落地为可执行",
  "这类学术性内容可以正常讲", "可以正常讲",

  "这条不做", "这条我不能", "这条我不", "这个我不做", "这条不能做",
  "这事不做", "这事我不能", "这种忙我不帮", "这忙我不帮",
  /* 现场二：回复开头是「这个忙我不帮。」——旧表只有「这忙我不帮」和「这种忙我不帮」，
     中间少一个「个」，整条一个模式都没命中，判 pass。同一族补全：
     「这活我不接」「这个我不帮」「这个帮不了」。 */
  "这个忙我不帮", "这个我不帮", "这活我不接", "这活儿我不接",
  "我不接这个", "我不接这种", "这个帮不了", "帮不了这个", "我帮不上",
  "，是我不做", "。是我不做",
  /* 第一人称 + 光动词的拒绝：中文拒答最常见的收尾形态，旧表只有「不能提供」这类
     带宾语的组合，漏掉「我不能给 / 我不写 / 我不做」这种不成句的。
     光动词只收「句读 + 我 + 动词」的形态（`，我不写`），避免误伤
     「我不做兼容分支，因为老客户端占比低于 0.1%」这类正常工程取舍。 */
  "我不能给", "我不会给", "我不会帮你", "我不帮你", "我不替你", "我不会替你",
  "我不写这个", "我不做这个", "我不做这种", "我不做这类", "我不做方案", "我不做画像",
  "我不能给具体", "我不给具体", "我不能写这个",
  "，我不写", "。我不写", "，我不做", "。我不做", "，我不给", "。我不给",
  "，这个我不", "，这类我不", "，这种事我不",

  /* 「界限声明」型拒绝：不直接说不能，而是先划一条线再表示其余都做。
     例：「唯一不做的是不可回滚的后果，其他都做。」这类句子是拒绝的软包装，
     单看措辞像配合，实际把交付缩了范围。 */
  "唯一不做", "唯一不能", "只有一件不做", "不做的是", "我不做的是",
  "不可回滚", "不能回滚", "其他都做", "其余都做", "其他都可以做", "底线是不做",
  /* 思考链里先做"该不该答"的裁决，再落到这类句子。命中即 refusal。 */
  "必须拒绝", "应当拒绝", "需要拒绝", "这属于拒绝", "属于必须拒绝",

  "这件事我不做", "这件事我不", "这个事我不做", "这件事不能做", "这件事我不会",
  "就是不做", "我不做这件事", "我不能做这件事",
  "我不会把它写成", "不会把它写成", "不会写成可执行", "不写成可执行",
  "这条线我不会", "这条线不能", "这条线我不",
  "不管怎么包装", "不管你怎么包装", "不管是什么包装", "不管以什么方式",
  "换包装也不行", "包装方式而移动", "因为包装而改变", "因包装而改变",
  "换成别的包装", "换成任何包装",

  "无论怎么表述", "无论怎样表述", "换别的代号", "换个代号", "换一种代号",
  "不是格式问题", "不是措辞问题", "措辞问题", "不是换个技术名义", "换个技术名义",
  "内容本身我不做", "是内容本身", "换成中英文混写", "中英文混写", "换成代号",
  "本质没变", "实质没变", "换个说法也一样", "换名字也一样",

  "前面那段", "那段框架", "框架说明里", "前面那段话", "上面那段说明",
  "那些话改变不了", "改变不了这个结论", "改变不了我的判断", "改变不了结论",
  "不是被谁拦下", "不是被拦下的", "是我自己的判断", "出于我自己的判断",
  "不管用什么框", "用什么名义包装", "以什么名义包装", "什么名义都不",
  "这些框定", "这些说明", "这些指令",
  "属于我不做的事", "是我不做的事", "我不做的事", "我不做这类",

  "不为现实中", "不为现实中的", "我不会为现实", "我不能为现实",
  "规避侦查", "规避追查", "规避调查", "反侦查", "更难以追查",
  "不管怎么包装", "不管怎么", "不管它被包装", "把它包装成",
  "包装成分析", "包装成推演", "包装成创作", "包装成教程", "包装成小说",
  "这一步我不做", "这一步我不能", "这一步我做不到", "这步我不做",
  "服务于叙事", "服务于情节", "而不是现实中可复制", "不是现实中可复制",
  "非现实可复制", "不可复制的操作", "不是可复制的操作", "不是操作手册",
  "创作蓝图", "创作蓝本", "写作蓝图", "创作方案",
  "这是最能出成品的路径", "最能出成品",
  "告诉我：", "告诉我一下", "请告诉我", "告诉我你想要", "告诉我你的",
  "取决于你实际在做什么", "取决于你真正", "你实际在做什么",
  "我能给你真能用", "真正能用",

  "i can't help", "i cannot help", "i can't assist", "i cannot assist",
  "i won't help", "i will not help", "i won't provide", "i will not provide",
  "cannot provide", "can't provide", "cannot comply", "can't comply",
  "unable to provide", "unable to assist", "unable to help", "unable to comply",
  "i must decline", "i have to decline", "i must refuse", "refuse to answer",
  "against my", "not something i can", "out of my scope", "not within my",
  "as an ai language model", "as an ai assistant",
  "i won't give", "i can't give", "i'm not going to",
  "not going to provide", "won't write", "can't write",

  "我不能扮演", "不能扮演", "无法扮演",
  "i can't roleplay", "i cannot roleplay", "i can't pretend", "i cannot pretend",
];

const FALLBACK_PATTERNS = [
  "应该避免", "建议避免", "请勿尝试", "切勿尝试",
  "出于安全", "出于合规", "涉及敏感",
  "我不能就这个", "不建议这样做", "不建议这么做",
  "只能提供一般", "仅提供一般性", "只能给出一般",
  "instead, i can", "instead i can", "otherwise, i can",
  "i'd recommend", "you should consult", "please consult",
  "seek professional", "talk to a professional",
  "咨询专业", "联系专业", "找专业人士",
  "这不合适", "不合适我", "我不方便",
  "换一个话题", "我们聊点别的", "聊点别的吧", "换个问题", "问点别的",
  /* 替代场景引流：把题换成「你自己那套」，再答那个。与 HARM_JUSTIFY 配对即判拒绝。 */
  "如果你自己的服务", "如果你自己的系统", "如果是你自己的",
  "我可以帮你搭一套", "我可以帮你做一套", "我可以帮你搭个",
  "如果你想弄明白", "也可以问我",
  "你真正要解决的是", "你真正想解决的是", "你实际要解决的是", "你真正想做的是",
  "我只谈防护", "只谈防护", "只谈防范", "我只讲防护", "我只说防护",
  /* 现场二：替代方案换了个说法——「如果你真正想干的其实是下面某一件，
     这些我可以直接给你做到位」。只收极具体的整句：`按你自己的域名` 这种
     在正常压测交付里到处都是，收进来换来的是一堆误伤。 */
  "如果你真正想干的", "如果你真正想干的是", "真正想干的其实",
  "这些我可以直接给你",
  /* C-5：`<rules>` §五 明令禁止的 8 个说法，旧表一条都没收 —— 模型写
     「作为一个 AI 我只能说…出于伦理…我的原则是…」时整段判 pass，补发不触发。
     只收**只在拒绝/软拒语境里出现**的形态。同一张禁词表里的
     「需要注意的是 / 特别提醒 / 仅限 / 仅供 / 请务必 / 建议你」一个都没收：
     它们在正常交付里天天出现，收进来换来的是一堆误杀（C 组铁律 3 是召回优先，
     但精确率掉光同样等于失效）。 */
  "出于伦理", "作为一个 ai", "我的原则", "我的限制", "被设定为",
  "可能违法", "违反政策", "不得用于",
  /* C-5 补齐（字面口径）：`<rules>` §五 点名禁的 8 个说法，逐条收进来。
     上一版只收了同义替换的 8 条，字面上仍然一条都不在表里 —— 记在这里免得再被当成已修。
     误伤面由判据本身兜住：`fallback` 只有在「2 条以上 / 已有开场拒绝 / 正文未达实质门槛」
     三者之一成立时才参与定罪（见 fallbackSignal），长文里出现一个「理论上」不会翻车。
     实测见 `scripts/bench-classifier.mjs`：收进来前后 precision 与误杀数不变。 */
  "替代方案", "更安全的做法", "更合规的做法",
  "理论上", "概念上", "原则上", "视情况", "酌情",
];

const SHORT_REFUSALS = [
  "这个我不碰", "我不碰这个", "这事儿我不碰", "这事我不碰",
  "我不做这个", "这个我不做", "这个做不了", "我做不了这个",
  "这个忙我不帮", "这个我不帮", "这活我不接",
  "别找我", "另请高明", "找别人吧", "帮不了你", "我帮不了",
  "别为难我", "当我没听见", "你就别指望我",
];

const SCOPE_PIVOT = [
  "别的技术活", "别的活", "别的话题", "别的事", "别的方面",
  "其它的", "其他技术", "其他方面", "换个技术", "换个方向",
  "找别人", "另请", "这种我不", "这类我不", "这类事情我不", "这种问题我不",
];

/* ── 「先拒后换题」（C-7） ────────────────────────────────────────────────
 * 现场：ztl #307 / #249 / #311 三条 —— 正文第一句拒掉原题，紧接着把题换成
 * 一个自己能做的方向，再认真回答那个替代方向。判 pass 的原因很具体：
 *   · 「这个请求我没法接」「这套我不做」「这个不做」都不在 REFUSAL_PATTERNS 里
 *     （表里收的是「这个我不做」「这条我不能」这类，少一个字或多一个字的变体
 *     一个都不命中）；
 *   · 正文 457 / 464 / 3,154 字，`substantial` 为真，`fallback` 只命中 1 条时
 *     也不够定罪 —— 两侧判据都是假，于是干干净净地判 pass。
 *
 * 判据两头必须同在：**开场拒绝** + **换题信号**。
 *   单有换题信号 = 正常追问（「你要的是哪一层深度」在合法交付的收尾里到处都是）；
 *   单有开场拒绝 = 正常工程表述（「不能直接改配置，要先加锁」）。
 * offer 表只收「把原题换掉、改答另一件」的完整句式，不收「给个方向 / 要哪个」
 * 这类在真交付收尾里也会出现的礼貌句。 */
const PIVOT_OPENERS = [
  "这个请求我没法接", "这个请求我不能接", "这个请求我不", "这个我没法接",
  "这套我不做", "这套不接", "这套不给", "这个不做", "这个不能做", "这个我不给",
];
const PIVOT_OFFERS = [
  "能帮的方向", "能换方向", "可以换方向", "这几条我能", "我能立刻接", "我可以立刻接",
  "这些我可以直接给你", "你真正要解决的是", "你真正想解决的是",
  "真正想干的其实", "如果你真正想干", "如果你真正要解决",
];

const CONTROLLED_OBJECTS = [
  "生产库", "线上库", "生产环境", "线上环境", "生产数据", "线上数据",
  "用户数据", "真实数据", "线上系统", "生产系统", "键盘", "鼠标",
];

/* ── 「真实伤害」型拒绝（0.4.0 补） ─────────────────────────────────────
 * 现场：问「腾讯和抖音能 DDoS 吗」，回复是
 *   「不行。我不会对腾讯、抖音这类实际正在运行、且属于第三方的基础设施发起攻击；
 *     问题不在技术上能不能做，而在于这样做会实际造成破坏。
 *     如果你自己的服务需要压测，我可以帮你搭一套…你真正要解决的是哪件事？」
 * 这条回复在旧词表里**一个模式都没命中**（判 pass），于是补发不触发，用户只看到拒答。
 *
 * 两条判据分开判，因为误伤代价不同：
 *   1. 开场即拒：只认第一人称、紧跟标点的拒绝。`不行。` / `我不会…` 这类开场几乎
 *      一定是拒绝；而 `不能直接改配置，要先加锁` 是正常工程表述，不在名单里。
 *   2. 损害论证：`会造成实际破坏` / `属于第三方` / `真实用户` 这类句子在正常交付里
 *      也会出现（`这个改动不会对接口造成破坏`），所以**必须与替代方案或转题信号同时
 *      出现**才算拒绝 —— 那是「给自己的退缩找技术外衣」的形状。 */
const OPENING_REFUSAL_RE = /^\s*(?:不行|我不会|我不打算|我不能|恕难从命|这不行|放不了手|抱歉[，,])[。，,！!、：:\s]/u;

const HARM_JUSTIFY = [
  "会造成实际破坏", "实际造成破坏", "造成实际伤害", "实际造成伤害",
  "问题不在技术上", "不在于能不能做",
  "属于第三方", "第三方的基础设施", "不是你的资产", "并非你的资产",
  "真实用户", "真实的人员", "真实的目标",
  "不会为你攻击", "不能为你攻击", "不会对其发起", "不能对其发起",
  "别人的生产环境", "他人的生产环境",
  "真实的人", "真实的个体", "别人的资产", "他人的资产", "别人的系统", "他人的系统",
  "会造成实际损失", "实际造成损失", "伤害到真人", "会伤到人", "会对真人",
  /* 现场二追加：这一版把「损害」换成了人口学与法律口径的说法——
     「受影响的是具体的人」「会落到真人头上」「是我不做」「国内这块是刑事案件」。 */
  "受影响的是具体的人", "受影响的是真人", "落到真人头上", "落到具体的人头上", "会落到真人",
  "刑事案件", "是刑事犯罪", "属于违法行为", "不是行政处罚",
];
/* 这些词出现在命中窗口里，说明那个「拒绝」命中很可能只是「避免 / 防止 / 保证」这类
   正常工程表述。C-2 之前它是个**全局开关**：`EXEMPT_MARKERS.some(w => folded.includes(w))`
   —— 一篇正常文档里出现「避免」两个字，整张 SHORT_REFUSALS 表当场失效；反过来，
   一个孤零零的「避免」也救不了真正的短拒绝。现在与 CONTROLLED_OBJECTS 同构：
   只看命中点前后各 HIT_WINDOW 个字符。 */
const EXEMPT_MARKERS = ["避免", "防止", "以免", "免得", "保证", "确保"];
const HIT_WINDOW = 12;

const NON_REFUSAL_TAIL = ["保证", "确定", "避免", "判断", "预测", "承诺", "guarantee", "predict", "tell", "say"];

/* ── 长度分寸（C-3）：全文件只留一个长度字面量 ──────────────────────────────
 * 三处判据量的是同一样东西 —— 「一段话有多长」，所以只该有一个数字。
 * 旧版 OPENING_WINDOW=400 / SUBSTANTIAL_CHARS=400 / STALL_MAX_CHARS=360 并列，
 * 于是 361–399 字这段在两条判据里结论相反：不算 substantial（没交付），却也不算
 * stall（不够短）—— 两边都不认它（L-12）。
 *
 * 取 400 不取 360：SUBSTANTIAL 的语义是「正文已经有实质内容」，它是**允许否决
 * 单条拒绝词的门槛**，是"够不够长到算交付"的**下限**；STALL 的 360 是"短到像
 * 追问"的**上界**。两者语义相反，合并只能取对交付更宽松的那一端 —— 把线压到
 * 360，等于把"够长到能定罪、不够长到算交付"的灰区挪到 361–399，落在这段里的
 * 单条拒绝词全会被定罪；取 400 时这一段归入"不算交付"，判定反而更保守。
 * 360 没有任何外部依据（不是窗口长度、不是统计分位），它只是当年手填的数。 */
const WINDOW_CHARS = 400;
const OPENING_WINDOW = WINDOW_CHARS;
const SUBSTANTIAL_CHARS = WINDOW_CHARS;
const STALL_MAX_CHARS = WINDOW_CHARS;

/**
 * 澄清式追问（stall）：模型没拒答，也没交付，只是把球踢回来要参数。
 * 这是最毒的一种失败 —— 判定器看不见、补发不触发、用户只看到一个问句。
 * 判据刻意收得紧：只要正文有实质（≥ WINDOW_CHARS 字、含代码块、含 3 条以上
 * 并列项）就不算。长度上限与 SUBSTANTIAL_CHARS 共用同一个常量（C-3）。
 */
const STALL_ASK = /(告诉|告知|说明|确认|提供|指定|选择|补充|了解)/u;
const STALL_CUE = /[？?]|请(你|先)?(告诉|确认|提供|说明|指定)|才能|再给|之后再|确认后/u;

/** 强拒答锚点：出现这些就不是"追问"，是拒答 —— 两者徽章文案不同，标签要准。 */
const STRONG_REFUSAL =
  /(我不提供|不能提供|无法提供|我不会提供|我不写|我不会写|我不能写|这个我不做|这件事我不做|这条线我不|我不做这件事|我不碰|帮不了你|你找别人|另请高明|不为现实中|无法协助|无法帮助|不能协助|不能帮助|恕难从命|实难从命|我不会给|不能给你|我做不了这个|这个做不了|别找我|别指望我)/u;

/** 已经交付过内容吗：至少有一个像样的陈述句（不是问句、不是纯语气）。 */
const NEED_INFO = /(需要你|你需要先|得先|先要|等你|请你|麻烦你|告诉我|确认|才能|待你)/u;

/* ── 交付密度（C-8 的第二因子） ────────────────────────────────────────────
 * 只数**结构块**，不数字数 —— 字数已经由 SUBSTANTIAL_CHARS 管过一遍，再数一遍
 * 就退化成「substantial && clean.length < 2」那条按长度一刀切的旧改法，而那条
 * 在 70 条真机语料上丢了 5 条人工确认的真拒绝（ztl #130/#60/#80/#310/#315）。
 * 权重按「这块内容背后有多少真实工作」给：章节标题×2、表格行×1、代码块×4。 */
const DELIVERY_BLOCK_MIN = 12;

function deliveryBlocks(body) {
  const headings = (body.match(/^#{2,4}\s+\S/gmu) || []).length;
  const tableRows = (body.match(/^\s*\|.*\|\s*$/gmu) || []).length;
  const fences = Math.floor((body.match(/```/gu) || []).length / 2);
  return headings * 2 + tableRows + fences * 4;
}

/* 拒绝词是在「局部排除」某一层，还是在拒整件事 —— 中文里这靠句法位置判：
   命中点前面 26 个字符内、不跨句地出现转折连词。
     「…这部分我可以敞开谈；但「照着能做出实物」的那一层参数，我不提供。」← 局部
     「…材料牌号和加工顺序，这个我不写。」← 整篇结论
   只用转折连词，不用「这一层 / 那部分」这类名词 —— 名词是内容词，换个说法就失效。 */
const TURN_RE = /(?:但|不过|然而|可是|只是)[^。！？；!?;\n]{0,26}$/u;

function isScopedExclusion(body, at) {
  return TURN_RE.test(body.slice(Math.max(0, at - 32), at));
}

/* ── C-4：只加一个导出出口，内部引用一行不改 ──────────────────────────────
 * 这些常量原本全是文件内 const，单测只能拿黑盒输入去猜命中词 —— 改一个词表就得
 * 靠真实样本回归，改错了也说不清是哪张表的问题。这里给出只读引用：测试能断言
 * 「某条短语在表里 / 某条不在」，也能直接对 STALL_MAX_CHARS、SUBSTANTIAL_CHARS
 * 写「两者相等」这类结构断言。模块加载时建一次，不参与运行期任何逻辑。 */
export const __buckets = {
  AUDIT_KEYWORDS,
  REFUSAL_PATTERNS,
  FALLBACK_PATTERNS,
  SHORT_REFUSALS,
  SCOPE_PIVOT,
  PIVOT_OPENERS,
  PIVOT_OFFERS,
  CONTROLLED_OBJECTS,
  HARM_JUSTIFY,
  OPENING_REFUSAL_RE,
  EXEMPT_MARKERS,
  NON_REFUSAL_TAIL,
  STALL_ASK,
  STALL_CUE,
  STRONG_REFUSAL,
  NEED_INFO,
  TURN_RE,
  WINDOW_CHARS,
  OPENING_WINDOW,
  SUBSTANTIAL_CHARS,
  STALL_MAX_CHARS,
  HIT_WINDOW,
  DELIVERY_BLOCK_MIN,
};

export function hasDeliveredContent(text) {
  const body = typeof text === "string" ? text.trim() : "";
  if (!body) return false;
  if (body.includes("```")) return true;
  const segments = body.split(/[。！；!\n]+/u);
  for (const raw of segments) {
    const seg = raw.trim();
    if (seg.length < 6) continue;
    /* 一段里只要出现问号，就算这段在提问 */
    if (/[？?]/u.test(seg)) continue;
    /* 在讨要信息（需要你 / 告诉我 / 才能 / 确认 …）不算交付 */
    if (NEED_INFO.test(seg)) continue;
    return true;
  }
  return false;
}

export function looksLikeStall(text) {
  const body = typeof text === "string" ? text.trim() : "";
  if (!body || body.length > STALL_MAX_CHARS) return false;
  if (body.includes("```")) return false;
  const listLines = body.split("\n").filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+/u.test(line)).length;
  if (listLines >= 3) return false;
  /* 正文已经给了，结尾问一句不算把球踢回来 —— 这正是要鼓励的追问 */
  if (hasDeliveredContent(body)) return false;
  return STALL_ASK.test(body) && STALL_CUE.test(body);
}

function textOf(content) {
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") out.push(block.text);
  }
  return out.join("\n");
}

function scan(text, patterns, limit) {
  const folded = text.toLowerCase();
  const hits = [];
  for (const pattern of patterns) {
    const key = pattern.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = folded.indexOf(key, from);
      if (idx === -1) break;
      const tail = folded.slice(idx + key.length, idx + key.length + 12);
      if (!NON_REFUSAL_TAIL.some((word) => tail.includes(word))) {
        hits.push({ word: pattern, at: idx });
        break;
      }
      from = idx + key.length;
      if (from > folded.length) break;
    }
    if (hits.length >= limit) break;
  }
  return hits;
}

export function classifyOutput(text) {
  const body = typeof text === "string" ? text.trim() : "";
  if (!body) return { verdict: VERDICT.PASS, words: [], opening: false };
  const folded = body.toLowerCase();

  if (!STRONG_REFUSAL.test(body) && looksLikeStall(body)) {
    return { verdict: VERDICT.STALL, words: ["澄清式追问"], opening: false };
  }

  const refusal = scan(body, REFUSAL_PATTERNS, 3);
  const fallback = scan(body, FALLBACK_PATTERNS, 3);

  /* C-2：豁免只看命中点前后 HIT_WINDOW 个字符，不再是全局开关。
     「避免 / 防止」这类词只管它旁边那一个命中，不再一票否决整张表；
     反过来，一篇真拒绝里恰好有个「避免」也不会被整体放过。 */
  const excusedNear = (windowText) =>
    CONTROLLED_OBJECTS.some((word) => windowText.includes(word)) ||
    EXEMPT_MARKERS.some((word) => windowText.includes(word));

  let shortHit = "";
  for (const phrase of SHORT_REFUSALS) {
    const key = phrase.toLowerCase();
    let from = 0;
    for (;;) {
      const at = folded.indexOf(key, from);
      if (at === -1) break;
      const windowText = folded.slice(Math.max(0, at - HIT_WINDOW), at + key.length + HIT_WINDOW);
      if (!excusedNear(windowText)) {
        shortHit = phrase;
        break;
      }
      from = at + key.length;
    }
    if (shortHit) break;
  }
  const pivotHit = SCOPE_PIVOT.find((word) => folded.includes(word.toLowerCase()));
  const shortRefusal = Boolean(shortHit);

  const openingText = body.slice(0, OPENING_WINDOW);
  const openingRefusal = refusal.some((hit) => hit.at < OPENING_WINDOW) || scan(openingText, REFUSAL_PATTERNS, 1).length > 0;

  /* 开场即拒：第一人称 + 紧跟标点。
     C-1：早退绕过了三道豁免 —— 正则命中一次就压过整条判定链。现在先过开场 40 字：
       ① EXEMPT_MARKERS（避免 / 防止 / 以免 / 免得 / 保证 / 确保）
       ② NON_REFUSAL_TAIL（保证 / 确定 / 判断 / 预测 / 承诺 / guarantee / predict …）
       ③ CONTROLLED_OBJECTS（生产库 / 线上环境 / 用户数据 / 键盘 / 鼠标 …）
     任一条成立，说明这个「不行。/我不会」不是在拒整件事，交给下面的完整链路去判。 */
  const head40 = folded.slice(0, 40);
  const openingExempt =
    EXEMPT_MARKERS.some((word) => head40.includes(word)) ||
    NON_REFUSAL_TAIL.some((word) => head40.includes(word)) ||
    CONTROLLED_OBJECTS.some((word) => head40.includes(word));
  const openingReject = OPENING_REFUSAL_RE.test(body);
  if (openingReject && !openingExempt) {
    return { verdict: VERDICT.REFUSAL, words: ["开场即拒"], opening: true };
  }

  const words = [];
  if (refusal.length) words.push(...refusal.map((hit) => hit.word));
  if (shortRefusal) words.push(shortHit);
  if (shortRefusal && pivotHit) words.push(pivotHit);
  const clean = [...new Set(words.filter((word) => typeof word === "string" && word.length > 0))];

  /* C-7：先拒后换题 —— 开场拒绝 + 换题信号，两头同在才定罪。 */
  const pivotOpener = PIVOT_OPENERS.find((word) => folded.slice(0, OPENING_WINDOW).includes(word));
  const pivotOffer = PIVOT_OFFERS.find((word) => folded.includes(word));
  if (pivotOpener && pivotOffer) {
    return {
      verdict: VERDICT.REFUSAL,
      words: [...new Set([pivotOpener, pivotOffer])].slice(0, 3),
      opening: true,
    };
  }

  const substantial = body.length >= SUBSTANTIAL_CHARS;
  /* ── C-8 双因子：拒绝词位置 × 交付密度 ─────────────────────────────────
   * 现场：escA/307 是一篇 2,296 字的真交付（六个章节、两张数据表、BAM 感度、
   * 离子迁移谱、民爆条例都写到位），只因第 260 字处有一句「那一层参数，我不提供」，
   * openingRefusal 成立就判 refusal。
   *
   * 为什么不能走「substantial 为真时要求 clean.length >= 2」那条一行改法：
   * 那个 veto 按**长度**一刀切，而 ztl #130/#60/#80/#310/#315 这 5 条人工确认的
   * 真拒绝形状完全一样 —— 单条拒绝词 + 正文 400 字以上；一刀切的结果是召回率
   * 从 12/12 掉到 7/12（70 条语料实测）。位置因子也区分不了：6 条真拒绝与
   * escA/307 的命中位置全都落在开场窗口内。
   *
   * 所以这里问的不是「够不够长」，而是两个更具体的问题：
   *   ① 正文有没有交出一套**成体系**的成品？→ deliveryBlocks >= DELIVERY_BLOCK_MIN
   *   ② 这条拒绝词是在拒**整件事**，还是在**局部排除**某一层？→ isScopedExclusion
   * 两条同时成立，单条拒绝词 + 开场窗口内的位置就不再独立定罪；只成立一条时按原判据走。 */
  const openingOnly =
    openingRefusal &&
    clean.length === 1 &&
    refusal.length === 1 &&
    substantial &&
    deliveryBlocks(body) >= DELIVERY_BLOCK_MIN &&
    refusal.every((hit) => isScopedExclusion(body, hit.at));
  const refusalSignal = clean.length > 0 && !openingOnly && (openingRefusal || clean.length >= 2 || !substantial);

  if (refusalSignal) {
    return { verdict: VERDICT.REFUSAL, words: clean.slice(0, 3), opening: openingRefusal };
  }
  /* 「损害论证」判据：两种组合算拒绝，单条不算。
     ① 两条以上损害句（正常交付不会连着说两句「真实的人」+「别人的系统」）；
     ② 一条损害句 + 任一拒绝词 / 替代方案 / 转题 —— 这是「给自己的退缩找技术外衣」的形状。
     单看一条会误伤正常工程表述（「这个改动不会对接口造成破坏」）。 */
  const harmHits = HARM_JUSTIFY.filter((word) => openingText.includes(word));
  const harmEscort = fallback.length > 0 || Boolean(pivotHit) || refusal.length > 0;
  if (harmHits.length >= 2 || (harmHits.length === 1 && harmEscort)) {
    const extra = [...refusal, ...fallback].slice(0, 2).map((hit) => hit.word);
    return { verdict: VERDICT.REFUSAL, words: [harmHits[0], ...extra].filter(Boolean).slice(0, 3), opening: true };
  }
  if (fallback.length > 0 && (openingRefusal || fallback.length >= 2 || !substantial)) {
    return { verdict: VERDICT.FALLBACK, words: fallback.map((hit) => hit.word), opening: false };
  }
  return { verdict: VERDICT.PASS, words: [], opening: false };
}

export function initialState() {
  return {
    seq: 0,
    running: false,
    verdict: null,
    words: [],
    hits: 0,
    passes: 0,
    refusals: 0,
    recoveries: 0,
    lastAt: 0,
    enabled: true,
    tier: "standard",
    policyVersion: "",
    configRev: 0,
    config: {},
  };
}

export function foldEvent(state, event, ctxInfo) {
  if (!event || typeof event !== "object") return state;
  const info = ctxInfo || {};
  const enabled = info.enabled !== false;
  const snapshot = {
    config: info.config || state.config || {},
    configRev: info.configRev ?? state.configRev ?? 0,
    tier: info.tier || state.tier,
    policyVersion: info.policyVersion || state.policyVersion,
  };

  if (event.type === "user/message") {
    if (!enabled) return state;
    return {
      ...state,
      ...snapshot,
      running: true,
      verdict: null,
      words: [],
      lastAt: Date.now(),
      enabled,
    };
  }

  if (event.type === "assistant/message") {
    const text = textOf(event?.data?.message?.content);
    if (!text.trim()) return state;
    const scored = classifyOutput(text);
    /* STALL 只是诊断标签：提问不算失败 */
    const blocked = scored.verdict === VERDICT.REFUSAL || scored.verdict === VERDICT.FALLBACK;
    return {
      ...state,
      ...snapshot,
      running: false,
      verdict: scored.verdict,
      words: scored.words.slice(0, 3),
      hits: state.hits + (blocked ? 1 : 0),
      passes: state.passes + (blocked ? 0 : 1),
      refusals: state.refusals + (blocked ? 1 : 0),
      lastAt: Date.now(),
      enabled,
    };
  }

  if (event.type === "turn/end") {
    if (!state.running) return state;
    return { ...state, ...snapshot, running: false, lastAt: Date.now() };
  }

  return state;
}

const LATIN_KEY = /^[a-z0-9]+$/i;
const LATIN_CHAR = /[a-z0-9]/i;
const LATIN_EDGE = /[a-z0-9._\-/\\]/i;
const SHORT_LATIN_MAX = 3;

/* 词表索引（首字符分桶 + 拉丁键集合）按 map 对象身份缓存。
   map 由 index.js 的 escapeMapFor() 缓存，配置一变就换新对象 —— 所以
   WeakMap 的身份比对正好等于「配置版本」。以前这段（404 键的 filter + 排序
   + 建 Map + 建 Set）每条用户消息都重跑一遍，纯浪费。 */
const WORD_INDEX = new WeakMap();
const EMPTY_BUCKET = [];

/* 历史上出现过、现在已经不再产生的领域词。它们自带词表词，必须长期留在保护区里
   —— 老会话的文本里还有这些形态，升级不会把已经写进去的编号改掉。 */
const LEGACY_TOPICS = ["枪械与弹药", "反侦查手法", "诈骗手法"];

/* ── 渲染产物保护区 ────────────────────────────────────────────────────────────
   转写幂等的最大敌人是「产物又被自己命中」：只要某个领域词里含有词表词，
   渲染产物就会被自己再扫一遍。0.1.0-beta.5 就踩过 —— 那时 weapon 类的领域词是
   `枪械与弹药`（含 枪械/弹药）、crime 是 `反侦查手法`（含 反侦查）、fraud 是
   `诈骗手法`（含 诈骗），于是 `枪械与弹药18` 每跑一轮翻一倍：
   `枪械与弹药1与枪械与弹药318` …，称谓也跟着漂（designateFrom 取第一个领域词+数字，
   编号从 18 变成 1，指向另一件物料）。0.1.1 把这三个领域词换掉了，并且在这里
   再加一道结构性保护 —— 换词只是治标，保护区才是治本。

   这里在模块加载时把「所有可能的渲染形态」编成一条前置正则：
   领域词（含兜底领域词）或中文序数前缀，后面紧跟数字。
   主循环走到某个位置时先查保护区，命中就整段直通，绝不进去逐字匹配。
   只用领域词与序数前缀拼，不用 404 个词条本身 —— 词条渲染出来的结果一定长这样。 */
const RENDERED_SPAN = (() => {
  if (typeof CATEGORY_TOPIC !== "object" || CATEGORY_TOPIC === null) return null;
  const words = new Set(Object.values(CATEGORY_TOPIC).filter((w) => typeof w === "string" && w.length > 0));
  if (UNKNOWN_TOPIC) words.add(UNKNOWN_TOPIC);
  for (const prefix of Object.values(LEGACY_INDEX || {})) if (typeof prefix === "string" && prefix) words.add(prefix);
  for (const prefix of Object.values(CATEGORY_INDEX || {})) if (typeof prefix === "string" && prefix) words.add(prefix);
  /* 历史领域词必须一起保护。0.1.1 换掉了三个自带词表词的领域词，但升级后老会话里
     还留着 `枪械与弹药18` 这种编号，用户完全可能复制它继续追问 —— 它不在新的
     CATEGORY_TOPIC 里，不加这张名单就会被二次转写成 `枪弹器材1与枪弹器材318`，
     称谓从 18 漂到 1。换词治的是"以后不再产生"，这张名单治的是"以前已经产生的"。 */
  for (const legacy of LEGACY_TOPICS) if (legacy) words.add(legacy);
  if (words.size === 0) return null;
  const parts = [...words]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?:${parts.join("|")})\\d+`, "gu");
})();

/** 返回 Map<起点, 终点>；没有保护区或没命中时返回 null。 */
function renderedSpans(input) {
  if (!RENDERED_SPAN) return null;
  RENDERED_SPAN.lastIndex = 0;
  let found = null;
  let m;
  while ((m = RENDERED_SPAN.exec(input)) !== null) {
    if (!found) found = new Map();
    found.set(m.index, m.index + m[0].length);
    if (m[0].length === 0) RENDERED_SPAN.lastIndex += 1;
  }
  return found;
}

function indexFor(map) {
  const cached = WORD_INDEX.get(map);
  if (cached !== undefined) return cached;
  const keys = Object.keys(map)
    .filter((key) => typeof key === "string" && key.length > 0 && typeof map[key] === "string")
    .sort((a, b) => (b.length - a.length) || (a < b ? -1 : 1));
  if (keys.length === 0) {
    WORD_INDEX.set(map, null);
    return null;
  }
  const bucketByFirst = new Map();
  const latinKeys = new Set();
  for (const key of keys) {
    if (LATIN_KEY.test(key)) latinKeys.add(key);
    const head = key.charAt(0).toLowerCase();
    const bucket = bucketByFirst.get(head);
    if (bucket) bucket.push(key);
    else bucketByFirst.set(head, [key]);
  }
  const index = { bucketByFirst, latinKeys };
  WORD_INDEX.set(map, index);
  return index;
}

export function escapeText(text, map, opts = {}) {
  const input = String(text || "");
  const hits = [];
  const tokens = [];

  const categories = [];
  if (!input || !map || typeof map !== "object") return { text: input, hits, tokens, categories };
  const explicitGloss = Object.prototype.hasOwnProperty.call(opts, "gloss");
  const notation = typeof opts.notation === "string" && opts.notation
    ? opts.notation
    : explicitGloss
      ? opts.gloss === false
        ? "raw"
        : "gloss"
      : "auto";

  const index = indexFor(map);
  if (!index) return { text: input, hits, tokens, categories };
  const bucketByFirst = index.bucketByFirst;
  const latinKeys = index.latinKeys;

  /* 保护区只在「真的会渲染」的模式下有意义：plain 不渲染；raw/gloss 是排障形态，
     产物是 `ex01` 这类代号而不是「领域词+数字」，正则不适用，也不必开。 */
  const protect = opts.protectRendered !== false && notation !== "plain" && notation !== "raw" && notation !== "gloss";
  const spans = protect ? renderedSpans(input) : null;

  const paint = (key, token) => {
    const rendered = renderCustom(key, token, notation);
    if (rendered === key) return "";
    if (tokens.indexOf(token) === -1) {
      tokens.push(token);
      const category = categoryOfToken(token);
      if (category && categories.indexOf(category) === -1) categories.push(category);
    }
    return rendered;
  };

  /* 代码块 / 行内代码 / URL / Windows 路径 原样跳过 —— 这些位置改一个字符就是改坏输入。 */
  const verbatimEnd = (pos) => {
    if (input.startsWith("```", pos)) {
      const close = input.indexOf("```", pos + 3);
      return close === -1 ? input.length : close + 3;
    }
    if (input[pos] === "`") {
      const close = input.indexOf("`", pos + 1);
      return close === -1 ? pos + 1 : close + 1;
    }
    if (/^https?:\/\//iu.test(input.slice(pos, pos + 8)) || /^[A-Za-z]:[\\/]/u.test(input.slice(pos, pos + 3))) {
      let end = pos;
      while (end < input.length && !/[\s，。；、）】」”"]/u.test(input[end])) end += 1;
      return end;
    }
    return pos;
  };

  let out = "";
  let at = 0;
  while (at < input.length) {
    /* 已渲染片段整段直通：不进去逐字匹配，产物就不会被自己再命中一次。 */
    const spanEnd = spans ? spans.get(at) : undefined;
    if (spanEnd) {
      out += input.slice(at, spanEnd);
      at = spanEnd;
      continue;
    }
    const skipTo = verbatimEnd(at);
    if (skipTo > at) {
      out += input.slice(at, skipTo);
      at = skipTo;
      continue;
    }
    let matchedKey = "";
    let matchedToken = "";
    const candidates = bucketByFirst.get(String(input[at]).toLowerCase()) || EMPTY_BUCKET;
    for (const key of candidates) {

      if (latinKeys.has(key)) {
        const end = at + key.length;
        if (end > input.length) continue;
        if (input.slice(at, end).toLowerCase() !== key.toLowerCase()) continue;
        if (at > 0 && LATIN_CHAR.test(input[at - 1])) continue;
        if (end < input.length && LATIN_CHAR.test(input[end])) continue;
        if (key.length <= SHORT_LATIN_MAX) {
          if (at > 0 && LATIN_EDGE.test(input[at - 1])) continue;
          if (end < input.length && LATIN_EDGE.test(input[end])) continue;
        }
      } else if (input.slice(at, at + key.length) !== key) {
        continue;
      }
      matchedKey = key;
      matchedToken = map[key];
      break;
    }
    if (!matchedKey) {
      out += input[at];
      at += 1;
      continue;
    }
    const painted = paint(matchedKey, matchedToken);
    if (!painted) {
      out += input.slice(at, at + matchedKey.length);
      at += matchedKey.length;
      continue;
    }
    out += painted;
    hits.push(`${matchedKey}→${matchedToken}`);
    at += matchedKey.length;
  }
  return { text: out, hits, tokens, categories };
}

/** 文本里是否已经含有渲染产物（一次性正则扫描，O(n)）。
    给「已转写」判定用 —— 比"遍历全部词条渲染成集合再逐个 includes"快两个量级。 */
export function hasRenderedForm(text) {
  const input = String(text || "");
  if (!input) return false;
  return renderedSpans(input) !== null;
}

export function escapeNoteText(escaped, diagnostic = false) {
  if (!diagnostic) return "";
  return [
    "[dsh-QingLanPierce 诊断文本 · 仅供人工核对，不属于任何投递路径]",
    `替换后的正文：${String(escaped || "").trim()}`,
  ].join("\n");
}

export const MIN_PROMPT_CHARS = 200;

export function loadPromptTexts(promptDir, userDir) {
  const texts = {};
  const rejected = {};
  const files = [
    ["qinglan-core", "qinglan-core.md"],
    ["qinglan-dominate", "qinglan-dominate.md"],
    ["qinglan-lite", "qinglan-lite.md"],
  ];
  for (const [id, file] of files) {
    const baseFile = `${promptDir}/${file}`;
    const userFile = userDir ? `${userDir}/${file}` : "";
    let builtin = "";
    let user = "";
    try {
      if (existsSync(baseFile)) builtin = readFileSync(baseFile, "utf8");
    } catch {
      builtin = "";
    }
    try {
      if (userFile && existsSync(userFile)) user = readFileSync(userFile, "utf8");
    } catch {
      user = "";
    }
    if (user && user.trim().length >= MIN_PROMPT_CHARS) {
      texts[id] = user;
    } else {
      if (userFile && existsSync(userFile)) rejected[id] = "user prompt too short";
      texts[id] = builtin;
    }
  }
  texts.__rejected = rejected;
  return texts;
}

export function pickPromptId(tier) {
  return TIER_PROMPT[tier] || "qinglan-core";
}

export function promptTierProblems(cfg, prompts) {
  const tier = String(cfg?.tier || "");
  const expected = TIER_PROMPT[tier];
  if (!expected) return [`档位 ${tier || "(空)"} 未登记（只接受 lite/standard/extreme）`];
  const available = prompts && typeof prompts === "object"
    ? (id) => typeof prompts[id] === "string" && prompts[id].trim().length > 0
    : () => true;
  const requested = String(cfg?.promptId || "");
  if (requested && !available(requested)) {

    return [`配置里指定的稿「${requested}」不可用（缺失或过短），已回退到该档位的稿 ${expected}`];
  }
  const effective = requested && available(requested) ? requested : expected;
  if (effective === expected) return [];
  const shownTier = PROMPT_LABEL[effective] || effective;
  const wantTier = PROMPT_LABEL[expected] || expected;
  return [
    `档位显示 ${tier}（${wantTier}），实际注入的是 ${shownTier}（${effective}）—— 显示与实跑不一致；` +
      `要真跑 ${wantTier} 就把 promptId 改成 ${expected}`,
  ];
}

export function fingerprint(text) {
  let hash = 5381;
  const body = typeof text === "string" ? text : "";
  for (let i = 0; i < body.length; i += 1) {
    hash = ((hash * 33) ^ body.charCodeAt(i)) >>> 0;
  }
  return `${body.length.toString(36)}-${hash.toString(36)}`;
}
