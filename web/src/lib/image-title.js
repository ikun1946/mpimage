const TITLE_MAX_CHARS = 8
const TITLE_MAX_LATIN = 16
const HAN = /\p{Script=Han}/u
const COUNTER_LEAD =
  /^(?:[一二两三四五六七八九十几](?:位|只|条|棵|朵|群|座|张|幅|片|把|盏|匹|头)|一个|一名)/
const CLAUSE_LEAD =
  /^(?:(?:请|帮我|给我|为我|麻烦)?(?:生成|绘制|创作|设计|制作|画)(?:一张|一幅|一套|一个|一组|一份|一款)?|换(?:一身|一套|一件)?|一整套|整套|一套|一位|一个|一名|一只|一条|一幅|一张|一组|一份|一款|一件|一柄|一束|画面(?:中|里|上)?(?:是|为|有)?|图中|图片(?:中|里)?|照片(?:中|里)?|主体(?:是|为)?|描绘(?:了)?|展现(?:了)?|呈现(?:了)?|这[位只张幅])/
const STOPWORDS =
  /(一位|一个|一名|一幅|一张|一套|一整套|整套|一组|一份|一款|一件|一柄|一束|画面|图片|照片|整体|采用|构图|镜头|视角|中景|前景|背景|人物|置于|位于|呈现|生成|给出|要求|风格|光线|光影|色调|氛围|质感|细节|非常|十分|并且|然后|以及|同时|彩色|高清|高细节|无缝)/g
const TECHNICAL_CLAUSE =
  /(分辨率|像素|画质|高质量|高细节|超高清|高清|镜头|视角|景深|焦段|构图|光线|光影|色调|色彩|饱和度|风格|材质|质感|渲染|笔刷|比例|横版|竖版|方图|正方形|纯色|无缝|背景色|留白|不要|禁止|要求|参考图|提示词|尺寸|画幅|画面主体|基本信息|外貌特征|角色名称|人物名称|正向提示词|反向提示词|画面描述|画风与机位|整体风格|整体设定|电影质感|电影级)/
const INSTRUCTION_CLAUSE =
  /(严格参考|只参考|参考图|图片\s*[一二三四五六七八九十\d]|图\s*[一二三四五六七八九十\d]|改为|改成|换成|替换|去掉|删除|保持.{0,8}不变|其余.{0,4}不变|其他.{0,4}不变|按以下|按照|根据|基于|提示词(?:修改|改写|优化)|修改图片|调整图片)/
const COLOR_MODIFIER =
  /^(?:纯?白色|黑色|红色|青色|金色|银色|浅色|深色|灰色|蓝色|绿色|紫色|粉色|棕色|彩色)(?:的)?/
const PLACE_MARK =
  /(?:独立在|独立于|行走在|漫步在|站立在|站在|立在|侧坐在|坐在|卧在|躺在|趴在|蹲在|走在|立于|位于|置身于?|停在|飘在|浮在|悬在)/
const PLACE_TAIL = /(?:的|之|里|中|间|旁|前|后|下|上)/
const ACTION_MARKS = [
  [/(?:手持|手拿|手握|握着|拿着|执着|举着|提着)/, '持'],
  [/(?:撑着|打着)/, '撑'],
  [/(?:抱着|怀抱|托着|端着|捧着)/, '捧'],
  [/(?:牵着)/, '牵'],
  [/(?:背负|背着|斜挎)/, '负'],
  [/(?:骑着|跨坐)/, '骑'],
  [/(?:抚着|弹着|抚琴|弹琴)/, '抚'],
  [/(?:读着|看着书|阅读)/, '读'],
  [/(?:吹奏|吹着)/, '吹'],
]
const INSTRUCTION_HINTS = [
  [/脸型|五官|面部|长相|容貌/, '面部调整'],
  [/服装|衣服|服饰|穿搭|衣裙|裙子|旗袍|外套/, '服装调整'],
  [/发型|头发|发髻|发饰|刘海|马尾/, '发型调整'],
  [/光影|光线|灯光|色调|氛围/, '光影调整'],
  [/背景|场景|环境|空间/, '场景调整'],
  [/姿势|动作|站姿|坐姿|身材|体态|身形/, '姿态调整'],
  [/画幅|画布比例|画面比例|构图|视角/, '构图调整'],
]
const GENRES = [['仙侠', /仙侠/], ['修仙', /修仙/], ['古风', /古风|国风/], ['科幻', /科幻/], ['赛博', /赛博/], ['奇幻', /奇幻/], ['现代', /现代/], ['校园', /校园/], ['机甲', /机甲/], ['末日', /末日/]]
const SUBJECTS = ['大师兄', '大师姐', '蛇族神明', '仙子', '女神', '神明', '少女', '女子', '男子', '少年', '老者', '公子', '书生', '剑客', '侠客', '美人', '美女', '帅哥', '白鹿', '仙鹤', '橘猫']
const NAMED_DESIGN_SUBJECT =
  /(?:^|[，,。；;\n])\s*(?:单体|原创|概念|一只|一个|一名|一位|这只|这位)?([\p{Script=Han}A-Za-z0-9]{2,8}?)(?:角色|生物|怪物|人物)?(?:设定图|设计图|设定稿)/u
const GENERIC_DESIGN_SUBJECTS = new Set([
  '角色', '人物', '生物', '怪物', '主体', '形象', '造型', '设计', '设定',
  '服装', '服饰', '男性', '女性', '男子', '女子',
])
const OBJECTS = ['泰拉石战镰', '广袖襦裙', '齐胸襦裙', '厨娘装', '油纸伞', '战镰', '襦裙', '长袍', '铠甲', '盔甲', '斩马刀', '大砍刀', '砍刀', '长剑', '长弓', '古琴', '折扇', '团扇', '茶席', '灯笼', '礼服', '旗袍', '汉服']
const SETTINGS = [['江南园林', /江南[^，。\n]{0,8}园林/], ['园林', /园林|庭院/], ['江南', /江南/], ['竹林', /竹林/], ['雪地', /雪地|雪原/], ['雨巷', /雨巷/], ['山林', /山林|山间/], ['湖畔', /湖畔|湖边/], ['宫殿', /宫殿|皇宫/], ['校园', /校园|教室/], ['街巷', /街巷|街道/], ['书房', /书房/], ['茶室', /茶室/], ['小屋', /小屋|木屋/], ['窗台', /窗台/]]
const TIMES = [['月夜', /月夜|月下|月光/], ['雪夜', /雪夜/], ['雨夜', /雨夜/], ['清晨', /清晨|早晨/], ['黄昏', /黄昏|夕阳|落日/], ['夜景', /夜景|夜晚|夜色/]]
const STYLE_ONLY = new Set(['高质量', '高细节', '电影', '电影级', '3d', 'cg', '少年', '少女', '女子', '男子', '青年', '现代', '古风', '仙侠', '修仙', '角色', '人物', '场景', '画面', '服装', '服饰', '特写', '面部特写', '美女', '五官', '眼睛', '鼻子', '嘴巴', '耳朵', '脸型', '头发', '角色服装', '服装设计', '角色设计', '角色设定', '设计稿', '设定稿', '设定图'])
const TECHNICAL_TITLE = /(?:无缝背景|纯色背景|白色无缝|无缝纯色|纯色无缝|高细节|高质量|电影质感|电影感|分辨率|像素|(?:角色|服装)?设计[一二三四五六七八九十\d]|3D|CG|\d+(?:K|[:：]\d+))/i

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

function extractCoreEntity(text) {
  const noBlocks = String(text || '')
    .replace(/【[^】\r\n]*】/g, ' ')
    .replace(/（[^）\r\n]{0,80}）/g, ' ')
    .replace(/\([^)\r\n]{0,80}\)/g, ' ')
  const firstLine = (noBlocks.split(/\r?\n/).find(line => line.trim()) || '').trim()
  if (!firstLine) return ''
  const segments = firstLine.split(/[，,。；;：:]/).map(s => s.trim()).filter(Boolean)
  const candidates = segments.filter(seg =>
    !/^(?:3D|CG|国漫|写实|电影级|超清|高清|道具|武器|装备|载具|物品|角色|人物|场景|单体)?.*(?:资产设定图|设定图|设计图|提示词|参考图)$/i.test(seg) &&
    !/^(?:画面|整体|背景|材质|风格|画质|光影|光线|构图|视角|比例|分辨率)/.test(seg),
  )
  for (const seg of candidates) {
    const cleanSeg = seg
      .replace(/^(?:请|帮我|给我|绘制|生成|画|设计|制作|创作|呈现|展示)(?:一张|一幅|一套|一个|一把|一只)?/, '')
      .replace(/^(?:画面主体是|画面主体为|主体是|主体为|核心主体是|一把|一柄|单把|一只|一件|一辆|一台|一架|一枚|一个)+/, '')
    const afterDe = cleanSeg.split('的').pop() || cleanSeg
    for (const ending of ENTITY_NOUN_ENDINGS) {
      const idx = afterDe.lastIndexOf(ending)
      if (idx < 0) continue
      let head = afterDe.slice(0, idx + ending.length)
        .replace(/^(?:3D国漫写实CG|3DCG|国漫写实CG|3D|CG)?(?:道具|武器|装备|载具|物品|资产)?(?:资产)?(?:设定图|设计图|设定)?/, '')
        .replace(/^(?:哑光|磨砂|拉丝|做旧|生锈|锈蚀|反光|透明|半透明|发光|金属|塑料|木质|铁|钢|铜|铝|钛合金|碳纤维)+/, '')
        .replace(/^(?:展开锁定态|锁定态|展开|折叠态|折叠式|折叠|收缩态|可折叠)+/, '折叠')
        .replace(/^(?:深|浅|暗|亮|纯|哑光)?(?:黑|白|灰|红|蓝|绿|黄|金|银|棕|褐|紫|青|粉)(?:色)?(?:的)?/, '')
      for (let guard = 0; guard < 3; guard += 1) {
        const prev = head
        head = head.replace(/^(?:战术|军用|折叠|哑光|黑色|白色|银色|金色|硬派|越野|折叠式|折叠)+/, m => m.includes('折叠') ? '折叠' : '')
        if (head === prev) break
      }
      const compact = head.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
      if ([...compact].length >= 2 && [...compact].length <= 6) return compact
      const shortHead = [...compact].slice(-5).join('')
      if (shortHead.length >= 2) return shortHead
      return ending
    }
  }
  return ''
}

export function shortPromptTitle(text) {
  const source = String(text || '').trim()
  if (!source) return '未命名'
  if (!HAN.test(source)) return latinTitle(source)

  const explicit = explicitName(source)
  if (explicit) return explicit
  const view = designView(source)
  if (view) return view
  const cleanSource = source
    .replace(/统一负面词\s*[（(]\s*(?:negative\s*)?prompt\s*[）)]/gi, ' ')
    .replace(/(?:negative|positive|polished)?\s*prompt\s*[:：]?/gi, ' ')

  const pool = cleanSource
    .replace(/【[^】\r\n]{1,30}】/g, '\n')
    .split(/[，,。；;\n]/)
    .map(part => part.trim())
    .filter(part => part && !TECHNICAL_CLAUSE.test(part) && !INSTRUCTION_CLAUSE.test(part))

  for (const clause of pool.slice(0, 5)) {
    const mark = clause.match(PLACE_MARK)
    if (!mark || mark.index === undefined) continue
    const rawSubject = clause.slice(0, mark.index)
    if (ACTION_MARKS.some(([pattern]) => pattern.test(rawSubject))) continue
    const subject = normalizeSubject(rawSubject)
    const place = cutPlace(clause.slice(mark.index + mark[0].length))
    if ([...subject].length < 2) continue
    const parts = rawSubject.split('的').filter(Boolean)
    const shortModifier = parts.length >= 2 && [...(parts.at(-2) || '')].length <= 2
    const placeLead = [...place].slice(0, 2).join('')
    const candidate = shortModifier || [...placeLead].length < 2
      ? subject
      : `${placeLead}${compactHead(subject, TITLE_MAX_CHARS - [...placeLead].length)}`
    const title = usable(candidate, source)
    if (title) return title
  }

  for (const clause of pool.slice(0, 5)) {
    const title = actionTitle(clause, source)
    if (title) return title
  }

  const entity = extractCoreEntity(source)
  if (entity) return entity

  if (INSTRUCTION_CLAUSE.test(cleanSource)) {
    const targeted = instructionTitle(cleanSource, false)
    if (targeted) return targeted
  }

  const concept = conceptTitle(cleanSource)
  if (concept) return concept

  for (const clause of pool.slice(0, 5)) {
    const title = usable(normalizeSubject(clause), source)
    if (title) return title
  }

  if (INSTRUCTION_CLAUSE.test(cleanSource)) {
    const fallback = instructionTitle(cleanSource)
    if (fallback) return fallback
  }

  for (const clause of pool.slice(0, 5)) {
    const body = normalizeSubject(clause).replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
    if ([...body].length < 2) continue
    const title = usable(compactHead(body, TITLE_MAX_CHARS), source)
    if (title) return title
  }
  return '未命名'
}

function cleanTitle(raw) {
  return [...String(raw || '').trim().split(/\r?\n/)[0]
    .replace(/^(?:标题|名字|名称|短名)\s*[:：]\s*/, '')
    .replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')].slice(0, TITLE_MAX_CHARS).join('')
}

function maxFor(title) {
  return HAN.test(title) ? TITLE_MAX_CHARS : TITLE_MAX_LATIN
}

function looksCopied(title, prompt) {
  const compactTitle = title.replace(/\s/g, '')
  if ([...compactTitle].length < 4) return false
  const raw = String(prompt || '')
  const compactRaw = raw.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
  if (compactRaw.startsWith(compactTitle)) {
    const rest = compactRaw.slice(compactTitle.length)
    if (/[\p{Script=Han}A-Za-z0-9]/u.test(rest[0] || '') || [...rest].length >= 3) return true
  }
  return [raw, ...raw.split(/[，,。！？?；;：:｜|·•\r\n【】\[\]（）()]/)]
    .map(part => part.replace(/\s/g, '').replace(/^(?:[一二三四五六七八九十\d]+[、.．])/, ''))
    .filter(Boolean)
    .some(part => part.startsWith(compactTitle) && /[\p{Script=Han}A-Za-z0-9]/u.test(part[compactTitle.length] || ''))
}

function usable(raw, prompt, allowCopied = false) {
  const source = String(raw || '').trim()
  const title = HAN.test(source)
    ? source.replace(/^(?:标题|名字|名称|短名)\s*[:：]\s*/, '').replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')
    : source.replace(/\s+/g, ' ')
  if ([...title].length < 2 || [...title].length > maxFor(title)) return ''
  if (/^\d+$/.test(title) || TECHNICAL_TITLE.test(title) || STYLE_ONLY.has(title.toLowerCase()) || STYLE_ONLY.has(title)) return ''
  if (!allowCopied && looksCopied(title, prompt)) return ''
  return title
}

function instructionTitle(source, includeDefault = true) {
  let best = null
  for (const [pattern, title] of INSTRUCTION_HINTS) {
    const match = pattern.exec(source)
    if (!match || match.index === undefined) continue
    const nearby = source.slice(Math.max(0, match.index - 20), match.index)
    const targeted = /(?:将|把|给|为|修改|调整|更换|换|改)[^，。；\n]{0,20}$/.test(nearby)
    if (!best || (targeted && !best.targeted) || (targeted === best.targeted && match.index < best.index)) {
      best = { title, index: match.index, targeted }
    }
  }
  return best?.title || (includeDefault ? '内容调整' : '')
}

function compactHead(value, max) {
  return [...value].slice(-Math.max(0, max)).join('')
}

function stripColor(value) {
  const stripped = value.replace(COLOR_MODIFIER, '')
  return stripped.length >= 4 ? stripped : value
}

function explicitName(source) {
  for (const pattern of [/(?:角色|人物|道具|武器|场景|主体)?名称\s*[:：]\s*([^\r\n]+)/, /【(?:角色|人物|道具|武器|场景|主体)?名称】\s*([^\r\n]+)/]) {
    const match = pattern.exec(source)
    const candidate = match?.[1]?.split(/[·•｜|，,（(【\[]/)[0] || ''
    const title = cleanTitle(candidate)
    if (usable(title, source, true)) return title
  }
  return ''
}

function designView(source) {
  const view = [['三视图', /三视图/], ['二视图', /二视图|正背面对照|正背面/], ['四视图', /四视图/], ['多视图', /多视图/], ['设定', /设定稿|设定图|设定表/]]
    .find(([, pattern]) => pattern.test(source))?.[0] || ''
  if (!view) return ''
  const genre = GENRES.find(([, pattern]) => pattern.test(source))?.[0] || ''
  const garment = ['厨娘装', '广袖襦裙', '齐胸襦裙', '长袍', '襦裙', '铠甲', '盔甲', '礼服', '校服', '道袍', '汉服', '西装', '旗袍'].find(item => source.includes(item)) || ''
  const namedSubject = namedDesignSubject(source, genre)
  const subject = garment || namedSubject || SUBJECTS.find(item => source.includes(item)) || (/男性|男装|男子/.test(source) ? '男装' : /女性|女装|女子|少女/.test(source) ? '女装' : /服装|服饰/.test(source) ? '服装' : '角色')
  const candidates = namedSubject && !garment
    ? [`${genre}${subject}`, `${genre}${subject}${view}`, `${subject}${view}`, `角色${view}`]
    : [`${genre}${subject}${view}`, `${subject}${view}`, `${genre}${subject}`, `角色${view}`]
  for (const candidate of candidates) {
    const title = usable(candidate, source)
    if (title) return title
  }
  return ''
}

function namedDesignSubject(source, genre) {
  const match = NAMED_DESIGN_SUBJECT.exec(source)
  if (!match?.[1]) return ''
  let subject = match[1].replace(COUNTER_LEAD, '')
  if (genre) subject = subject.split(genre).join('')
  if ([...subject].length < 2) return ''
  if (
    /(?:科|目|属)(?:掠食|猎食|伏击)/.test(subject) ||
    STYLE_ONLY.has(subject) ||
    GENERIC_DESIGN_SUBJECTS.has(subject)
  ) {
    return ''
  }
  return subject
}

function normalizeSubject(raw) {
  let body = raw
  for (let guard = 0; guard < 3; guard += 1) {
    const next = body.replace(CLAUSE_LEAD, '')
    if (next === body) break
    body = next
  }
  body = stripColor(body.replace(COUNTER_LEAD, '').replace(STOPWORDS, '').trim())
  body = body.replace(/^(?:是|为)/, '')
  if (!body.includes('的')) return body
  const parts = body.split('的').filter(Boolean)
  const head = parts.at(-1) || ''
  const modifier = parts.at(-2) || ''
  return `${[...modifier].length <= 2 ? modifier : ''}${head}`
}

function cutPlace(raw) {
  const body = raw.replace(STOPWORDS, '')
  const index = body.search(PLACE_TAIL)
  return (index > 0 ? body.slice(0, index) : body).trim()
}

function objectHead(raw) {
  const body = stripColor((raw.split(/[，,。；;\n]|(?:在|于|独立|站立|缓步|走|坐|卧|并|而|与|和)/)[0] || '')
    .replace(COUNTER_LEAD, '').replace(STOPWORDS, '').replace(/^(?:一把|一柄|一只|一束|一件|一个|一条|一盏|一张)/, ''))
  return [...(body.split('的').filter(Boolean).at(-1) || '').replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '')].slice(-4).join('')
}

function actionTitle(clause, source) {
  let earliest = null
  for (const [pattern, verb] of ACTION_MARKS) {
    const match = pattern.exec(clause)
    if (match?.index === undefined || !match[0]) continue
    if (!earliest || match.index < earliest.index) earliest = { index: match.index, match: match[0], verb }
  }
  if (!earliest) return ''
  const subject = normalizeSubject(clause.slice(0, earliest.index))
  const object = objectHead(clause.slice(earliest.index + earliest.match.length))
  if ([...subject].length < 2 || !object) return ''
  const last = [...object].at(-1) || ''
  const short = ['持', '撑', '抚', '读', '吹', '牵', '负', '骑'].includes(earliest.verb) && /[剑刀枪镰弓斧锤扇伞琴笛书杖马]$/.test(last)
  const action = short ? `${earliest.verb}${last}` : `${earliest.verb}${[...object].slice(-2).join('')}`
  const budget = TITLE_MAX_CHARS - [...action].length
  return budget >= 2 ? usable(`${compactHead(subject, budget)}${action}`, source) : ''
}

function conceptTitle(source) {
  const genre = GENRES.find(([, pattern]) => pattern.test(source))?.[0] || ''
  const subject = SUBJECTS.find(item => source.includes(item)) || ''
  const object = OBJECTS.find(item => source.includes(item)) || ''
  const setting = SETTINGS.find(([, pattern]) => pattern.test(source))?.[0] || ''
  const time = TIMES.find(([, pattern]) => pattern.test(source))?.[0] || ''
  const core = [subject, object !== subject && !subject.includes(object) ? object : ''].filter(Boolean).join('')
  let title = genre || (subject ? time || setting : '') || ''
  title += core
  if (!core) title = [genre, setting, time].filter(Boolean).join('')
  for (const qualifier of [genre, time, setting]) {
    if (!qualifier || title.includes(qualifier) || [...title].length > 4) continue
    if ([...title].length + [...qualifier].length <= TITLE_MAX_CHARS) title += qualifier
  }
  return title ? usable(title, source) : ''
}

function latinTitle(source) {
  const parts = source.split(/[，,。；;:\n]/).map(part => part.trim()).filter(Boolean)
  for (const part of parts) {
    if (/^(?:(?:negative|positive|polished)?\s*prompt|style|quality)$/i.test(part)) continue
    const words = part.replace(/[^A-Za-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean)
      .filter(word => !/^(a|an|the|of|in|on|at|with|and|for|to|no|not|without|avoid|exclude|prompt|style|quality|high|best|masterpiece|detailed|ultra|hd|4k|8k|3d|cg|guoman|concept|art|cinematic|realistic|anime|illustration|render|rendering)$/i.test(word))
      .slice(0, 2)
    const title = words.join(' ')
    if (usable(title, source)) return title
  }
  return '未命名'
}
