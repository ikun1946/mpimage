import { callChatCompletion } from '../prompts/chat-completion.js'

/** 拼图卡片左下角的名字：最多 8 个字，服务端决定用哪个文本模型 */
export const IMAGE_TITLE_MAX_CHARS = 8
/** 纯英文提示词时放宽到 16 个字符，否则名字只剩半个单词 */
const IMAGE_TITLE_MAX_LATIN = 16

/** 标题只是锦上添花，不能拖住生图结果；超时就退回提示词里的关键信息 */
const TITLE_TIMEOUT_MS = 12_000
const TITLE_PROMPT_LIMIT = 6_000
const TITLE_REASONING_BUDGET = 1024

export interface ImageTitleOptions {
  baseUrl: string
  model: string
  reasoningEffort?: string
}

const TITLE_SYSTEM_PROMPT = [
  '你是画境的画面命名助手。通读用户给的生图提示词，为这张图起一个中文短名。',
  '',
  '起名方法：第一步找出画面的核心主体（道具/武器/载具/人物/动物/场景的名字）；',
  '第二步在主体名前后加一个简短限定（材质、颜色、数量、状态、动作或场景），组合成 2 到 8 个汉字。',
  '',
  '参考样例：折叠工兵铲、哑光黑战术刀、改装越野车、古风少女执剑、江南园林仕女、月下白鹿、',
  '雪夜归舟、修仙男装二视图、青瓷茶席、雨夜古巷。',
  '',
  '硬性要求：',
  '1. 只写名字本身，不要标点、引号、书名号、解释、编号、语气词。',
  '2. 主体名称必须准确直白：道具、武器、载具等本体词（如「工兵铲」「折叠椅」「越野车」）直接沿用本名即可，绝不能把工兵铲刻意改成铁锹或铲具。不要直接截取「一位/一把/3D国漫写实CG」等开头套话。',
  '3. 不要用「一位」「一个」「一名」「这幅」「这张」「画面」「图中」开头。',
  '4. 不要写纯风格词（高清、超清、写实、电影感、唯美、高级感、壁纸、插画）。',
  '5. 名字要具体：宁可写「竹筏渔火」，也不要写「美丽夜景」。',
  '6. 不要把操作说明当名字：「保持不变」「改为」「参考图」「图片1」「其余不变」都不是名字。',
  '7. 名字必须能让人想到具体主体、场景或状态，不能只写「不变」「修改」「调整」「参考」这类抽象词。',
  '8. 不要输出「角色名称」「基本信息」「正向提示词」「角色服装设计」等文档栏目或未完成短语。',
  '9. 设计稿写清对象与视图，如「修仙男装二视图」；改图写清调整对象，如「面部调整」。',
  '10. 中文标题控制在 2 到 8 个字；纯英文提示词最多 16 个英文字符。',
  '11. 提示词可能包含正向提示词、负面词、参数或栏目字段；只依据正向可见画面命名，忽略负面清单、尺寸参数和文档模板。',
  '12. 局部修饰特征（如锯齿、划痕、铰链、螺纹）不能取代整体主体充当名字（工兵铲不能起名叫「短锯齿」）。',
].join('\n')

const TITLE_REPAIR_PROMPT = [
  '上一个名字不合格：它是文档栏目、纯风格词、局部细节碎片或操作说明，没写出整体主体。',
  '请直接写出画面核心主体的本名（如「工兵铲」「越野车」），可带一个简短限定，总共 2 到 8 个汉字。',
  '只输出这个名字，不要任何解释、编号或标点。',
].join('\n')

/** 模型常见的前缀：「标题：」「名字：」之类 */
function stripTitlePrefix(text: string): string {
  return text.replace(/^(?:标题|名字|名称|短名)\s*[:：]\s*/, '')
}

/** 清掉模型可能带上的标点、引号、空格，保留汉字/字母/数字，不做截断 */
export function cleanImageTitle(raw: string): string {
  let text = String(raw || '').trim().split(/\r?\n/)[0] || ''
  text = stripTitlePrefix(text)
  text = text.replace(/[《》「」『』【】（）()"'“”‘’<>]/g, '')
  text = text.replace(/[，。！？、；：,.!?;:～~…—\-\s]/g, '')
  return text.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
}

/** 兼容旧调用：清洗后硬性截到 8 个字 */
export function sanitizeImageTitle(raw: string): string {
  return [...cleanImageTitle(raw)].slice(0, IMAGE_TITLE_MAX_CHARS).join('')
}

const HAN = /\p{Script=Han}/u

function titleMaxChars(title: string): number {
  return HAN.test(title) ? IMAGE_TITLE_MAX_CHARS : IMAGE_TITLE_MAX_LATIN
}

/**
 * 判定标题是不是从提示词片段直接截出来的半截话。
 * 完整分句（「橘猫」「面部调整」）可以接受；后面仍接汉字或字母，说明砍在词句中间。
 */
function looksCopiedFromPrompt(title: string, prompt: string): boolean {
  const compactTitle = title.replace(/\s/g, '')
  if ([...compactTitle].length < 4) return false
  const raw = String(prompt || '')
  const compactRaw = raw.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
  if (compactRaw.startsWith(compactTitle)) {
    const remainder = compactRaw.slice(compactTitle.length)
    const next = remainder[0] || ''
    if (/[\p{Script=Han}A-Za-z0-9]/u.test(next) || [...remainder].length >= 3) return true
  }
  const segments = [
    raw,
    ...raw.split(/[，,。！？?；;：:｜|·•\r\n【】\[\]（）()]/),
  ]
    .map(segment => segment
      .replace(/\s/g, '')
      .replace(/^(?:[一二三四五六七八九十\d]+[、.．])/, ''))
    .filter(Boolean)
  return [...new Set(segments)].some(text => {
    if (!text.startsWith(compactTitle)) return false
    const next = text[compactTitle.length] || ''
    return /[\p{Script=Han}A-Za-z0-9]/u.test(next)
  })
}

/**
 * 量词只在开头才是「照抄句子」的信号（一位、三只、两把…）；
 * 出现在中间往往是正常名字（竹林一片、雪落满城）。
 */
const TITLE_COUNTER_LEAD =
  /^(?:[一二两三四五六七八九十几](?:位|只|条|棵|朵|群|座|张|幅|片|把|盏|匹|头)|一个|一名)/
/** 标题以这些动词/助词结尾，说明是半句话而不是名字 */
const BAD_TITLE_ENDINGS = /[站坐卧倚立在的着了是和与而并把被从向于]/
/** 标题里出现这些词，说明写成了句子 */
const BAD_TITLE_WORDS = /(正在|已经|然后|并且|以及|同时|这是|那是)/
/** 操作说明、参考关系、状态约束不是画面名 */
const INSTRUCTION_TITLE_PATTERN =
  /^(?:图|图片|参考|保持|修改|调整|其余|其他|将|把|不变|按|按照|根据|基于|使用|提示词|请|帮我|给我|生成|绘制|创作|制作|设计|角色名称|人物名称|道具名称|场景名称|武器名称|主体名称|基本信息|外貌特征|正向提示词|反向提示词|画面描述)|(?:不变|保持|相同|一致|原样|改为|改成)$/

const GENERIC_LEADS = [
  '一位', '一个', '一名', '一幅', '一张', '一套', '一整套', '整套', '一组', '这只', '这位',
  '画面', '图中', '图片', '照片', '图像', '整体',
]

/** 整条名字只有风格词时不算名字 */
const STYLE_ONLY_TITLES = new Set([
  '高清', '超清', '超高清', '高清壁纸', '写实', '写实风', '唯美', '唯美风',
  '电影感', '高级感', '质感', '画质', '壁纸', '插画', '摄影', '特写',
  '纯色背景', '白色背景', '人像', '人物', '美女', '帅哥', '风景', '画面',
  '服装', '衣服', '服饰', '发型', '头发', '光影', '背景', '场景', '角色',
  '面部', '五官', '面容', '效果', '修改', '调整', '参考',
  '高质量', '超高质量', '高细节', '电影', '电影级', '动漫', '国漫', '3d', 'cg',
  '角色服装', '服装设计', '角色设计', '角色设定', '设计稿', '设定稿', '设定图',
  '白色无缝', '无缝背景', '纯色', '基本信息', '基本信息女', '基本信息男', '正向提示词',
  '反向提示词', '画面描述', '中性表情', '均匀棚拍柔光', '古风', '国风', '仙侠', '修仙',
  '现代', '科幻', '赛博', '奇幻', '校园', '机甲', '末日', '青年', '少年', '少女', '女子', '男子',
])

const TECHNICAL_TITLE_PATTERN =
  /(?:无缝背景|纯色背景|白色无缝|无缝纯色|纯色无缝|棚拍|高细节|高画质|超高清|电影质感|电影感|次表面散射|景深|构图|镜头|视角|分辨率|像素|(?:角色|服装)?设计[一二三四五六七八九十\d]|\d+[kK]|\d+[:：]\d+|3[Dd]|CG)/

/** 标题是否真的像名字：长度 2–8（英文 16）、不是提示词片段、不是泛泛的栏目或风格词 */
export function isUsableImageTitle(
  title: string,
  prompt: string,
  options: { allowPromptPrefix?: boolean } = {},
): boolean {
  const chars = [...title]
  if (chars.length < 2 || chars.length > titleMaxChars(title)) return false
  if (/^\d+$/.test(title)) return false
  if (STYLE_ONLY_TITLES.has(title) || STYLE_ONLY_TITLES.has(title.toLowerCase())) return false
  if (TECHNICAL_TITLE_PATTERN.test(title) && !/调整$/.test(title)) return false
  if (GENERIC_LEADS.some(lead => title.startsWith(lead))) return false
  if (TITLE_COUNTER_LEAD.test(title)) return false
  if (BAD_TITLE_WORDS.test(title)) return false
  if (BAD_TITLE_ENDINGS.test(title)) return false
  if (INSTRUCTION_TITLE_PATTERN.test(title)) return false
  if (!options.allowPromptPrefix && looksCopiedFromPrompt(title, prompt)) return false
  return true
}

/** 提示词里的技术参数、风格套话：这些分句不适合拿来命名 */
const TECHNICAL_CLAUSE =
  /(分辨率|像素|画质|高画质|高质量|超高质量|高细节|超高清|高清|镜头|视角|景深|焦段|构图|光线|光影|色调|色彩|饱和度|风格|材质|质感|渲染|笔刷|比例|横版|竖版|方图|正方形|纯色|无缝|背景色|留白|不要|禁止|要求|参考图|提示词|尺寸|画面底部|画幅|画面主体|中轴线|基本信息|外貌特征|角色名称|人物名称|正向提示词|反向提示词|画面描述|画风与机位|整体风格|整体设定|电影质感|电影级)/

/** 修改要求、参考图坐标与“保持不变”的约束，不适合拿来当标题 */
const INSTRUCTION_CLAUSE =
  /(严格参考|只参考|参考图|图片\s*[一二三四五六七八九十\d]|图\s*[一二三四五六七八九十\d]|改为|改成|换成|替换|去掉|删除|保持.{0,8}不变|其余.{0,4}不变|其他.{0,4}不变|按以下|按照|根据|基于|(?:按|根据|按照|基于).{0,8}提示词|提示词(?:修改|改写|优化)|修改图片|调整图片)/

/** 分句开头的套话：「画面是一位」「图中」「描绘了」… */
const CLAUSE_LEAD =
  /^(?:(?:请|帮我|给我|为我|麻烦)?(?:生成|绘制|创作|设计|制作|画)(?:一张|一幅|一套|一个|一组|一份|一款)?|换(?:一身|一套|一件)?|一整套|整套|一套|一位|一个|一名|一只|一条|一幅|一张|一组|一份|一款|一件|一柄|一束|画面(?:中|里|上)?(?:是|为|有)?|图中|图片(?:中|里)?|照片(?:中|里)?|主体(?:是|为)?|描绘(?:了)?|展现(?:了)?|呈现(?:了)?|这[位只张幅])/

const FALLBACK_STOPWORDS =
  /(一位|一个|一名|一幅|一张|一套|一整套|整套|一组|一份|一款|一件|一柄|一束|画面|图片|照片|整体|采用|构图|镜头|视角|中景|前景|背景|人物|置于|位于|呈现|生成|给出|要求|风格|光线|光影|色调|氛围|质感|细节|非常|十分|并且|然后|以及|同时|彩色|高清|高细节|无缝)/g

/** 主体 + 位置/动作：「女子站在江南园林」「白鹿立在雪地里」 */
const PLACE_MARK =
  /(?:独立在|独立于|行走在|漫步在|站立在|站在|立在|侧坐在|坐在|卧在|躺在|趴在|蹲在|走在|立于|位于|置身于?|停在|飘在|浮在|悬在)/
/** 地点说到哪儿为止：园林的/窗台上/荷塘里 */
const PLACE_TAIL = /(?:的|之|里|中|间|旁|前|后|下|上)/

const COLOR_MODIFIER = /^(?:纯?白色|黑色|红色|青色|金色|银色|浅色|深色|灰色|蓝色|绿色|紫色|粉色|棕色|彩色)(?:的)?/

function compactHead(value: string, maxChars: number): string {
  const chars = [...value]
  return chars.slice(Math.max(0, chars.length - maxChars)).join('')
}

function usableTitle(
  raw: string,
  prompt: string,
  options: { allowPromptPrefix?: boolean } = {},
): string {
  const title = cleanImageTitle(raw)
  if (!title || [...title].length > titleMaxChars(title)) return ''
  return isUsableImageTitle(title, prompt, options) ? title : ''
}

function stripColorModifier(value: string): string {
  const stripped = value.replace(COLOR_MODIFIER, '')
  return stripped.length >= 4 ? stripped : value
}

function explicitNameTitle(source: string): string {
  const patterns = [
    /(?:角色|人物|道具|武器|场景|主体)?名称\s*[:：]\s*([^\r\n]+)/,
    /【(?:角色|人物|道具|武器|场景|主体)?名称】\s*([^\r\n]+)/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(source)
    const candidate = match?.[1]?.split(/[·•｜|，,（(【\[]/)[0] || ''
    const title = usableTitle(candidate, source, { allowPromptPrefix: true })
    if (title) return title
  }
  return ''
}

const DESIGN_VIEWS: Array<[string, RegExp]> = [
  ['三视图', /三视图/],
  ['二视图', /二视图|正背面对照|正背面/],
  ['四视图', /四视图/],
  ['多视图', /多视图/],
  ['设定', /设定稿|设定图|设定表|设定板/],
]
const DESIGN_GENRES: Array<[string, RegExp]> = [
  ['仙侠', /仙侠/],
  ['修仙', /修仙/],
  ['古风', /古风|国风/],
  ['科幻', /科幻/],
  ['赛博', /赛博/],
  ['奇幻', /奇幻/],
  ['现代', /现代/],
  ['校园', /校园/],
  ['机甲', /机甲/],
  ['末日', /末日/],
]
const DESIGN_GARMENTS = [
  '厨娘装', '广袖襦裙', '齐胸襦裙', '长袍', '襦裙', '铠甲', '盔甲',
  '礼服', '校服', '道袍', '汉服', '西装', '旗袍', '风衣', '制服',
]
const DESIGN_NAMED_SUBJECT =
  /(?:^|[，,。；;\n])\s*(?:单体|原创|概念|一只|一个|一名|一位|这只|这位)?([\p{Script=Han}A-Za-z0-9]{2,8}?)(?:角色|生物|怪物|人物)?(?:设定图|设计图|设定稿)/u
const ANIMAL_CLASSIFIER_LEAD = /^[只条位名个匹]/
const GENERIC_DESIGN_SUBJECTS = new Set([
  '角色', '人物', '生物', '怪物', '主体', '形象', '造型', '设计', '设定',
  '服装', '服饰', '男性', '女性', '男子', '女子',
])

function firstPresentLabel(source: string, definitions: Array<[string, RegExp]>): string {
  return definitions.find(([, pattern]) => pattern.test(source))?.[0] || ''
}

function findNamedDesignSubject(source: string, genre: string): string {
  const match = DESIGN_NAMED_SUBJECT.exec(source)
  if (!match?.[1]) return ''
  let subject = match[1].replace(TITLE_COUNTER_LEAD, '')
  if (genre) subject = subject.split(genre).join('')
  if ([...subject].length < 2) return ''
  if (/(?:科|目|属)(?:掠食|猎食|伏击)/.test(subject)) return ''
  if (
    STYLE_ONLY_TITLES.has(subject) ||
    GENERIC_DESIGN_SUBJECTS.has(subject) ||
    BAD_TITLE_WORDS.test(subject)
  ) {
    return ''
  }
  return subject
}

function designViewTitle(source: string): string {
  const view = firstPresentLabel(source, DESIGN_VIEWS)
  if (!view) return ''
  const genre = firstPresentLabel(source, DESIGN_GENRES)
  const garment = DESIGN_GARMENTS.find(item => source.includes(item)) || ''
  const gender = /男性|男装|男生|男子|少男/.test(source)
    ? '男装'
    : /女性|女装|女生|女子|少女/.test(source)
      ? '女装'
      : ''
  const namedSubject = findNamedDesignSubject(source, genre)
  const explicitSubject = findConceptSubject(source)
  const subject =
    garment ||
    namedSubject ||
    explicitSubject ||
    gender ||
    (/服装|服饰|穿搭|衣着/.test(source) ? '服装' : '角色')
  const candidates =
    namedSubject && !garment
      ? [
          `${genre}${subject}`,
          `${genre}${subject}${view}`,
          `${subject}${view}`,
          `角色${view}`,
        ]
      : [
          `${genre}${subject}${view}`,
          `${subject}${view}`,
          `${genre}${subject}`,
          `角色${view}`,
        ]
  for (const candidate of candidates) {
    const title = usableTitle(candidate, source)
    if (title) return title
  }
  return ''
}

const ACTION_MARKS: Array<{ pattern: RegExp; verb: string }> = [
  { pattern: /(?:手持|手拿|手握|握着|拿着|执着|举着|提着)/, verb: '持' },
  { pattern: /(?:撑着|打着)/, verb: '撑' },
  { pattern: /(?:抱着|怀抱|托着|端着|捧着)/, verb: '捧' },
  { pattern: /(?:牵着)/, verb: '牵' },
  { pattern: /(?:背负|背着|斜挎)/, verb: '负' },
  { pattern: /(?:骑着|跨坐)/, verb: '骑' },
  { pattern: /(?:抚着|弹着|抚琴|弹琴)/, verb: '抚' },
  { pattern: /(?:读着|看着书|阅读)/, verb: '读' },
  { pattern: /(?:吹奏|吹着)/, verb: '吹' },
]

function objectHead(raw: string): string {
  const body = (raw
    .split(/[，,。；;\n]|(?:在|于|独立|站立|缓步|走|坐|卧|并|而|与|和)/)[0] || '')
    .replace(TITLE_COUNTER_LEAD, '')
    .replace(FALLBACK_STOPWORDS, '')
    .replace(/^(?:一把|一柄|一只|一束|一件|一个|一条|一盏|一张)/, '')
  const cleaned = stripColorModifier(body)
  const parts = cleaned.split('的').filter(Boolean)
  const head = parts[parts.length - 1] || ''
  return [...head.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')].slice(-4).join('')
}

function actionTitle(clause: string, source: string): string {
  let earliest: { index: number; match: string; verb: string } | null = null
  for (const mark of ACTION_MARKS) {
    const match = mark.pattern.exec(clause)
    if (match?.index === undefined || !match[0]) continue
    if (!earliest || match.index < earliest.index) {
      earliest = { index: match.index, match: match[0], verb: mark.verb }
    }
  }
  if (!earliest) return ''
  const subject = normalizeSubject(clause.slice(0, earliest.index))
  if ([...subject].length < 2) return ''
  const object = objectHead(clause.slice(earliest.index + earliest.match.length))
  if (!object) return ''
  const last = [...object].at(-1) || ''
  const singleObjectVerb = ['持', '撑', '抚', '读', '吹', '牵', '负', '骑'].includes(earliest.verb)
  const action = singleObjectVerb && /[剑刀枪镰弓斧锤扇伞琴笛书杖马]$/.test(last)
    ? `${earliest.verb}${last}`
    : `${earliest.verb}${[...object].slice(-2).join('')}`
  const subjectBudget = IMAGE_TITLE_MAX_CHARS - [...action].length
  if (subjectBudget < 2) return ''
  return usableTitle(`${compactHead(subject, subjectBudget)}${action}`, source)
}

const CONCEPT_GENRES: Array<[string, RegExp]> = [
  ['仙侠', /仙侠/],
  ['修仙', /修仙/],
  ['古风', /古风|国风/],
  ['科幻', /科幻/],
  ['赛博', /赛博/],
  ['奇幻', /奇幻/],
  ['现代', /现代/],
  ['校园', /校园/],
]
const CONCEPT_SUBJECTS = [
  '大师兄', '大师姐', '蛇族神明', '仙子', '女神', '神明', '少女', '女子', '男子', '少年',
  '老者', '公子', '书生', '剑客', '侠客', '美人', '美女', '帅哥', '白鹿', '仙鹤', '橘猫', '白猫',
  '黑猫', '战马', '狐狸',
]
const CONCEPT_OBJECTS = [
  '泰拉石战镰', '广袖襦裙', '齐胸襦裙', '厨娘装', '油纸伞', '战镰', '襦裙', '长袍',
  '铠甲', '盔甲', '斩马刀', '大砍刀', '砍刀', '长剑', '长弓', '古琴', '琵琶',
  '折扇', '团扇', '茶席', '灯笼', '书卷', '礼服', '旗袍', '西装', '道袍', '汉服',
]
const CONCEPT_SETTINGS: Array<[string, RegExp]> = [
  ['江南园林', /江南[^，。\n]{0,8}园林|园林[^，。\n]{0,8}江南/],
  ['园林', /园林|庭院/],
  ['江南', /江南/],
  ['竹林', /竹林/],
  ['雪地', /雪地|雪原/],
  ['雨巷', /雨巷/],
  ['山林', /山林|山间|深山/],
  ['湖畔', /湖畔|湖边|湖面/],
  ['宫殿', /宫殿|皇宫|宫廷/],
  ['校园', /校园|教室/],
  ['街巷', /街巷|街道|小巷/],
  ['书房', /书房/],
  ['茶室', /茶室/],
  ['小屋', /小屋|木屋/],
  ['窗台', /窗台/],
]
const CONCEPT_TIMES: Array<[string, RegExp]> = [
  ['月夜', /月夜|月下|月光/],
  ['雪夜', /雪夜/],
  ['雨夜', /雨夜/],
  ['清晨', /清晨|早晨|晨光/],
  ['黄昏', /黄昏|夕阳|落日/],
  ['夜景', /夜景|夜晚|夜色/],
]

function findConceptSubject(source: string): string {
  const direct = CONCEPT_SUBJECTS.find(item => source.includes(item))
  if (direct) return direct
  const match = /([\p{Script=Han}]{0,2}(?:猫|犬|鹿|鹤|鸟|马|狐|龙|凤|鱼))/u.exec(source)
  if (!match?.[1]) return ''
  const value =
    match[1]
      .split('的')
      .pop()
      ?.replace(ANIMAL_CLASSIFIER_LEAD, '')
      .replace(TITLE_COUNTER_LEAD, '') || ''
  return compactHead(value, 4)
}

function conceptTitle(source: string): string {
  const genre = firstPresentLabel(source, CONCEPT_GENRES)
  const subject = findConceptSubject(source)
  const object = CONCEPT_OBJECTS.find(item => source.includes(item)) || ''
  const setting = firstPresentLabel(source, CONCEPT_SETTINGS)
  const time = firstPresentLabel(source, CONCEPT_TIMES)
  const core = [subject, object !== subject && !subject.includes(object) ? object : '']
    .filter(Boolean)
    .join('')
  let title = genre || (subject ? (time || setting) : '') || ''
  title += core
  if (!core) title = [genre, setting, time].filter(Boolean).join('')
  for (const qualifier of [genre, time, setting]) {
    if (!qualifier || title.includes(qualifier)) continue
    if ([...title].length > 4) continue
    if ([...title].length + [...qualifier].length <= IMAGE_TITLE_MAX_CHARS) title += qualifier
  }
  return title ? usableTitle(title, source) : ''
}

/** 整条提示词都在讲怎么改图时，用被修改的对象生成一个明确的短名 */
const INSTRUCTION_TITLE_HINTS: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /脸型|五官|面部|长相|容貌/, title: '面部调整' },
  { pattern: /服装|衣服|服饰|穿搭|衣裙|裙子|旗袍|外套/, title: '服装调整' },
  { pattern: /发型|头发|发髻|发饰|刘海|马尾/, title: '发型调整' },
  { pattern: /光影|光线|灯光|色调|氛围/, title: '光影调整' },
  { pattern: /背景|场景|环境|空间/, title: '场景调整' },
  { pattern: /姿势|动作|站姿|坐姿|身材|体态|身形/, title: '姿态调整' },
  { pattern: /画幅|画布比例|画面比例|构图|视角/, title: '构图调整' },
]

function instructionFallbackTitle(prompt: string, includeDefault = true): string {
  if (!INSTRUCTION_CLAUSE.test(prompt)) return ''
  let best: { title: string; index: number; targeted: boolean } | null = null
  for (const item of INSTRUCTION_TITLE_HINTS) {
    const match = item.pattern.exec(prompt)
    if (!match || match.index === undefined) continue
    // “将衣服改成…”里的衣服是本次修改对象；“脸型保持不变”只是附带约束。
    const nearby = prompt.slice(Math.max(0, match.index - 20), match.index)
    const targeted = /(?:将|把|给|为|修改|调整|更换|换|改)[^，。；\n]{0,20}$/.test(nearby)
    if (!best || (targeted && !best.targeted) || (targeted === best.targeted && match.index < best.index)) {
      best = { title: item.title, index: match.index, targeted }
    }
  }
  return best?.title || (includeDefault ? '内容调整' : '')
}

/** 常见实体名词后缀：用来从长修饰短语里识别真正的「主体本体」，而不是切到后面的材质/纹理词 */
const ENTITY_NOUN_ENDINGS = [
  '工兵铲', '折叠铲', '铁铲', '铁锹', '铲子', '折叠椅', '折叠桌', '行军床', '手电筒', '登山包',
  '汽油桶', '油桶', '对讲机', '望远镜', '越野车', '摩托车', '吉普车', '轿车', '卡车', '自行车',
  '冲锋枪', '步枪', '手枪', '狙击枪', '霰弹枪', '机关枪', '加特林', '左轮手枪', '左轮', '手榴弹',
  '匕首', '军刀', '砍刀', '战术刀', '太刀', '武士刀', '唐刀', '横刀', '长刀', '短刀', '大刀', '菜刀',
  '长剑', '短剑', '宝剑', '古剑', '巨剑', '长枪', '长矛', '战斧', '短斧', '斧头', '开山刀', '蝴蝶刀',
  '弓弩', '盾牌', '防弹衣', '头盔', '防毒面具', '护目镜', '无人机', '摄像机', '三脚架', '发电机',
  '油锯', '电钻', '铁锤', '扳手', '螺丝刀', '锄头', '镰刀', '锯子', '打火机', '指南针', '急救包',
  '医疗箱', '水壶', '保温杯', '背包', '手提箱', '密码箱', '行李箱', '木箱', '水桶', '电池',
  '收音机', '手表', '怀表', '笔记本', '长鞭', '拳套', '双截棍', '灯笼', '茶壶', '茶杯', '酒瓶',
  '手机', '电脑', '耳机', '音箱', '相机', '机器人', '机甲', '面具', '手办', '玩偶',
  '鹿', '鹤', '猫', '犬', '狗', '狼', '虎', '狮', '熊', '狐', '龙', '蛇', '鹰', '鸟', '马', '鱼',
]

/**
 * 从提示词开头第一句里识别核心主体本体：
 * 剥掉风格/资产栏目头、量词、材质与尺寸括号后，找带本体名词后缀的中心词。
 * 例：「3D国漫写实CG道具资产设定图，…单把展开锁定态战术折叠工兵铲（总长约60厘米…）」→「折叠工兵铲」
 */
export function extractCoreEntityName(source: string): string {
  const raw = String(source || '')
  // 去掉【栏目】、【风格指令】等括号块，以及（60厘米…）尺寸参数
  const noBlocks = raw
    .replace(/【[^】\r\n]*】/g, ' ')
    .replace(/（[^）\r\n]{0,80}）/g, ' ')
    .replace(/\([^)\r\n]{0,80}\)/g, ' ')
  const firstLine = (noBlocks.split(/\r?\n/).find(line => line.trim()) || '').trim()
  if (!firstLine) return ''

  // 切掉明确的是非主体栏目段（「XX设定图」「XX提示词」之后的逗号段才是真正画面）
  const segments = firstLine.split(/[，,。；;：:]/).map(s => s.trim()).filter(Boolean)
  const candidates = segments.filter(seg =>
    !/^(?:3D|CG|国漫|写实|电影级|超清|高清|道具|武器|装备|载具|物品|角色|人物|场景|单体)?.*(?:资产设定图|设定图|设计图|提示词|参考图)$/i.test(seg) &&
    !/^(?:画面|整体|背景|材质|风格|画质|光影|光线|构图|视角|比例|分辨率)/.test(seg),
  )

  for (const seg of candidates) {
    const cleanSeg = seg
      .replace(/^(?:请|帮我|给我|绘制|生成|画|设计|制作|创作|呈现|展示)(?:一张|一幅|一套|一个|一把|一只)?/, '')
      .replace(/^(?:画面主体是|画面主体为|主体是|主体为|核心主体是|一把|一柄|单把|一只|一件|一辆|一台|一架|一枚|一个)+/, '')
    // 优先匹配带常见后缀的名词尾段（去「的」后取后半）
    const afterDe = cleanSeg.split('的').pop() || cleanSeg
    for (const ending of ENTITY_NOUN_ENDINGS) {
      const idx = afterDe.lastIndexOf(ending)
      if (idx < 0) continue
      let head = afterDe.slice(0, idx + ending.length)
      // 从右往左砍掉前面的材质、颜色、状态定语，保留最后 2～4 个字的限定
      head = head
        .replace(/^(?:3D国漫写实CG|3DCG|国漫写实CG|3D|CG)?(?:道具|武器|装备|载具|物品|资产)?(?:资产)?(?:设定图|设计图|设定)?/, '')
        .replace(/^(?:哑光|磨砂|拉丝|做旧|生锈|锈蚀|反光|透明|半透明|发光|金属|塑料|木质|铁|钢|铜|铝|钛合金|碳纤维)+/, '')
        .replace(/^(?:展开锁定态|锁定态|展开|折叠态|折叠式|折叠|收缩态|可折叠)+/, '折叠')
        .replace(/^(?:深|浅|暗|亮|纯|哑光)?(?:黑|白|灰|红|蓝|绿|黄|金|银|棕|褐|紫|青|粉)(?:色)?(?:的)?/, '')
        .replace(/^(?:战术|军用|民用|户外|便携|多功能|硬派|实用|复古|现代|未来|科幻|经典|单兵|求生|随身|原装|改装)+/, '')
      // 循环去修饰直到不再缩短
      for (let guard = 0; guard < 3; guard += 1) {
        const prev = head
        head = head.replace(/^(?:战术|军用|折叠|哑光|黑色|白色|银色|金色|硬派|越野|折叠式|折叠)+/, match =>
          match.includes('折叠') ? '折叠' : '',
        )
        if (head === prev) break
      }
      const compact = cleanImageTitle(head)
      if ([...compact].length >= 2 && [...compact].length <= 6) {
        const ok = isUsableImageTitle(compact, source, { allowPromptPrefix: true })
        if (ok) return compact
      }
      const shortHead = compactHead(cleanImageTitle(head), 5)
      if (isUsableImageTitle(shortHead, source, { allowPromptPrefix: true })) return shortHead
      if (isUsableImageTitle(ending, source, { allowPromptPrefix: true })) return ending
    }
  }
  return ''
}

/** 剥掉套话与量词，长修饰语只留中心词：「月下的白鹿」→「月下白鹿」 */
function normalizeSubject(raw: string): string {
  let body = raw
  for (let guard = 0; guard < 3; guard += 1) {
    const next = body.replace(CLAUSE_LEAD, '')
    if (next === body) break
    body = next
  }
  body = body.replace(TITLE_COUNTER_LEAD, '').replace(FALLBACK_STOPWORDS, '').trim()
  body = body.replace(/^(?:是|为)/, '')
  body = stripColorModifier(body)
  // 主体后面常跟状语，去掉才剩得下真正的名字
  body = body.replace(/(?:独自地?|正|正在|缓缓地?|慢慢地?|轻轻地?|静静地?|一个人|孤身)$/, '')
  if (!body.includes('的')) return body
  const parts = body.split('的').filter(Boolean)
  const head = parts[parts.length - 1] ?? ''
  const modifier = parts.length >= 2 ? (parts[parts.length - 2] ?? '') : ''
  // 两字以内的修饰值得带上：月下 + 白鹿
  return `${[...modifier].length <= 2 ? modifier : ''}${head}`
}

/** 切出地点：「江南园林的水榭里」→「江南园林」 */
function cutPlace(raw: string): string {
  const body = raw.replace(FALLBACK_STOPWORDS, '')
  const idx = body.search(PLACE_TAIL)
  return (idx > 0 ? body.slice(0, idx) : body).trim()
}

/** 英文提示词的兜底：取前几个实词，别把整句塞进卡片 */
function latinTitle(clause: string): string {
  const words = clause
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter(word => !/^(a|an|the|of|in|on|at|with|and|for|to|no|not|without|avoid|exclude|prompt|style|quality|high|best|masterpiece|detailed|ultra|hd|4k|8k|3d|cg|guoman|concept|art|cinematic|realistic|anime|illustration|render|rendering)$/i.test(word))
    .slice(0, 2)
  const title = words.join(' ').replace(/\s+/g, ' ').trim()
  return [...title].slice(0, IMAGE_TITLE_MAX_LATIN).join('').trim()
}

/**
 * 模型不可用或超时时的兜底：
 * 先把技术参数、风格套话的分句剔掉，再从剩下的句子里找「主体 + 地点」；
 * 没有地点就把长修饰语削掉只留中心词（中文名词是中心词在后）。
 */
export function fallbackImageTitle(prompt: string): string {
  const source = String(prompt || '').trim()
  if (!source) return '未命名'

  const clauses = source
    .split(/[，,。；;\n]/)
    .map(part => part.trim())
    .filter(Boolean)
  if (!clauses.length) return '未命名'

  // 纯英文提示词：没有汉字可供切词，取前两个实词
  if (!HAN.test(source)) {
    const latinClauses = source
      .split(/[，,。；;:\n]/)
      .map(part => part.trim())
      .filter(part => part && !/^(?:(?:negative|positive|main|polished)?\s*prompt|style|quality)$/i.test(part))
    const ordered = [
      ...latinClauses.filter(part => !TECHNICAL_CLAUSE.test(part) && !INSTRUCTION_CLAUSE.test(part)),
      ...latinClauses,
      ...clauses,
    ]
    for (const part of ordered) {
      const title = usableTitle(latinTitle(part), source)
      if (title) return title
    }
    return '未命名'
  }

  const explicit = explicitNameTitle(source)
  if (explicit) return explicit
  const normalizedSource = source
    .replace(/统一负面词\s*[（(]\s*(?:negative\s*)?prompt\s*[）)]/gi, ' ')
    .replace(/(?:(?:negative|positive|polished)\s+)?prompt\s*[:：]?/gi, ' ')
  const designView = designViewTitle(normalizedSource)
  if (designView) return designView


  const cleanedClauses = normalizedSource
    .replace(/【[^】\r\n]{1,30}】/g, '\n')
    .split(/[，,。；;\n]/)
    .map(part => part.trim().replace(/^(?:\d+[kK]|\d+:\d+)\s*/, ''))
    .filter(Boolean)
  const useful = cleanedClauses.filter(
    part => !TECHNICAL_CLAUSE.test(part) && !INSTRUCTION_CLAUSE.test(part),
  )
  const pool = useful

  for (const clause of pool.slice(0, 5)) {
    const mark = clause.match(PLACE_MARK)
    if (!mark || mark.index === undefined) continue
    const rawSubject = clause.slice(0, mark.index)
    if (ACTION_MARKS.some(item => item.pattern.test(rawSubject))) continue
    const subject = normalizeSubject(rawSubject)
    const place = cutPlace(clause.slice(mark.index + mark[0].length))
    if ([...subject].length < 2) continue
    // 主体自带短修饰（月下的白鹿）就单独用；修饰太长或没有，就用「地点两字 + 主体」
    const parts = rawSubject.split('的').filter(Boolean)
    const shortModifier =
      parts.length >= 2 && [...(parts[parts.length - 2] ?? '')].length <= 2
    let candidate = subject
    if (!shortModifier && place) {
      const placeLead = [...place].slice(0, 2).join('')
      const budget = IMAGE_TITLE_MAX_CHARS - [...placeLead].length
      if ([...placeLead].length >= 2 && budget >= 2) {
        candidate = `${placeLead}${compactHead(subject, budget)}`
      }
    }
    const title = usableTitle(candidate, source)
    if (title) return title
  }

  for (const clause of pool.slice(0, 5)) {
    const title = actionTitle(clause, source)
    if (title) return title
  }

  // 道具/武器/载具本体（非人物手持动作句）：优先按本体名命名，避免被材质、锯齿等修饰句带偏
  const coreEntity = extractCoreEntityName(normalizedSource)
  if (coreEntity) return coreEntity

  // 改图类提示词经常通篇都是“参考图片 / 改成 / 其余不变”，
  // 这种没有主体句时按被修改的对象命名，避免切出「不变」「其他不变」。
  const targetedInstruction = instructionFallbackTitle(normalizedSource, false)
  if (targetedInstruction) return targetedInstruction

  const concept = conceptTitle(normalizedSource)
  if (concept) return concept

  for (const clause of pool.slice(0, 5)) {
    const direct = usableTitle(normalizeSubject(clause), source)
    if (direct) return direct
  }

  const instructionTitle = instructionFallbackTitle(normalizedSource)
  if (instructionTitle) return instructionTitle

  for (const clause of pool.slice(0, 5)) {
    const body = normalizeSubject(clause).replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
    if ([...body].length < 2) continue
    const tail = usableTitle(compactHead(body, IMAGE_TITLE_MAX_CHARS), source)
    if (tail) return tail
  }
  // 提示词本身只有一个字（猫、鹤）：用它比「未命名」强
  const single = sanitizeImageTitle(source)
  if (single && isUsableImageTitle(single, source)) return single
  return '未命名'
}

const TITLE_MARKS = '①②③④⑤⑥⑦⑧⑨⑩'

/**
 * 一次请求出多张图时，卡片名不能全都一样（拼图墙上一摞同名卡片没法区分）。
 * 名字后面缀一个序号标记；标记不进字数上限，名字本身仍是 8 字以内。
 */
export function titleForImage(base: string, index: number, total: number): string {
  const name = base || '未命名'
  if (total <= 1) return name
  const mark = index < TITLE_MARKS.length ? TITLE_MARKS[index] : `(${index + 1})`
  return `${name}${mark}`
}

/**
 * 判断旧记录的名字是不是早期兜底产生的「错误局部碎片名」：
 * 例如提示词通篇讲工兵铲，名字却是「短锯齿」或「内容调整」「构图调整」这类泛泛改图标签。
 */
export function shouldRepairLegacyTitle(name: string, prompt: string): boolean {
  const rawName = String(name || '').trim()
  const source = String(prompt || '').trim()
  if (!rawName || !source) return false
  const cleanName = rawName.replace(/[①-⑩]|\(\d+\)$/g, '')
  const core = extractCoreEntityName(source)
  if (!core) return false
  if (cleanName === core || core.includes(cleanName) || cleanName.includes(core)) return false
  // 名字是泛泛调整标签，或者核心本体是道具/装备但当前名字跟它完全无关
  if (/^(?:内容|构图|场景|光影|背景|姿态|服装|发型|面部)调整$/.test(cleanName)) return true
  if (core.includes('铲') || core.includes('刀') || core.includes('剑') || core.includes('车') || core.includes('枪')) {
    return !promptCoreContainsToken(source, cleanName)
  }
  return false
}

function promptCoreContainsToken(source: string, token: string): boolean {
  if (!token || token.length < 2) return false
  // 名字里的每个字都不在主体附近出现，视为旧兜底错配
  const idx = source.indexOf(token)
  return idx >= 0 && !/(锯齿|划痕|螺纹|材质|边缘|背景|构图|色调|光影)/.test(source.slice(Math.max(0, idx - 2), idx + token.length + 2))
}

function candidatesFrom(raw: string): string[] {
  return String(raw || '')
    .split(/\r?\n/)
    .map(line => line.replace(/^[\s\-*•·\d.、]+/, ''))
    .map(line => cleanImageTitle(line))
    .filter(Boolean)
}

/**
 * 根据生图提示词生成拼图卡片名。
 * 任何失败都吞掉并退回提示词关键词，绝不影响生图主流程。
 */
export async function generateImageTitle(
  options: ImageTitleOptions,
  prompt: string,
): Promise<string> {
  const source = String(prompt || '').trim()
  if (!source) return '未命名'

  // 两次模型调用加在一起也要有上限，标题不能拖住出图
  const deadline = Date.now() + 18_000
  const focusPrompt = source.slice(0, TITLE_PROMPT_LIMIT)

  const ask = async (
    systemPrompt: string,
    extra = '',
  ): Promise<{ title: string; raw: string }> => {
    const remaining = deadline - Date.now()
    if (remaining < 2_500) return { title: '', raw: '' }
    const rawEffort = String(options.reasoningEffort || '').trim().toLowerCase()
    const effectiveEffort = rawEffort && rawEffort !== 'none' ? 'low' : ''
    const result = await callChatCompletion(
      {
        baseUrl: options.baseUrl,
        model: options.model,
        timeoutMs: Math.min(TITLE_TIMEOUT_MS, remaining),
        reasoningEffort: effectiveEffort || undefined,
      },
      {
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `提示词：${focusPrompt}\n\n${extra || '请只输出 2 到 8 个汉字的短名，不要标点和解释。'}`,
          },
        ],
        maxTokens: effectiveEffort ? TITLE_REASONING_BUDGET : 48,
        temperature: 0.3,
      },
    )
    const candidates = candidatesFrom(result.content)
    const first = candidates.find(title => isUsableImageTitle(title, source))
    return {
      title: first || '',
      raw: cleanImageTitle(candidates[0] || result.content),
    }
  }

  try {
    const first = await ask(TITLE_SYSTEM_PROMPT)
    if (first.title) return first.title

    // 第一次不合格（常见是把提示词首句截短）：再纠正一次，
    // 标题本来就和生图并行，这点额外耗时不会让用户多等。
    const repairHint = first.raw
      ? `${TITLE_REPAIR_PROMPT}\n上一个不合格名字：${first.raw.slice(0, 40)}`
      : TITLE_REPAIR_PROMPT
    const repaired = await ask(TITLE_SYSTEM_PROMPT, repairHint)
    if (repaired.title) return repaired.title
  } catch {
    // 走兜底
  }
  return fallbackImageTitle(source)
}
