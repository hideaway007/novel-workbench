import type { z } from 'zod';
import type {
  ChapterContract,
  LlmBookOutline,
  LlmChapterBeats,
  LlmConcepts,
  LlmStyleTrials,
  LlmUnitPlans,
  LlmWorldSetup,
} from './contracts.js';

export type ConceptCard = z.infer<typeof LlmConcepts>['concepts'][number];
export type WorldSetupData = z.infer<typeof LlmWorldSetup>;
export type StyleTrialsData = z.infer<typeof LlmStyleTrials>;
export type BookOutlineData = z.infer<typeof LlmBookOutline>;
export type UnitPlansData = z.infer<typeof LlmUnitPlans>;
export type ChapterBeatsData = z.infer<typeof LlmChapterBeats>;

export interface SampleDraftFinding {
  checkId: 'C05' | 'C08';
  category: string;
  severity: 'warning' | 'info';
  message: string;
  quote: string;
  para: number;
  evidence: Array<{ seq: number | null; para: number | null; quote: string }>;
  suggestion: string;
  fixOptions: Array<{ text: string; note: string }>;
}

export interface SampleDraftData {
  variants: [string, string];
  findings: SampleDraftFinding[];
  facts: {
    events: Array<{
      kind: 'state' | 'resource' | 'relation' | 'knowledge' | 'thread' | 'event';
      summary: string;
      evidence_quote: string;
      evidence_para: number;
      risk: 'low' | 'medium' | 'high';
    }>;
    newEntities: Array<{ name: string; type: 'character' | 'item' | 'location'; description: string }>;
  };
}

export interface TrackSparkPack {
  id: 'wuxia' | 'xuanhuan' | 'suspense' | 'urban' | 'xianxia' | 'history';
  label: string;
  tagline: string;
  hooks: string[];
  concepts: ConceptCard[];
  world: WorldSetupData;
  styles: StyleTrialsData['trials'];
  outline: BookOutlineData;
  units: UnitPlansData;
  beats: ChapterBeatsData;
  firstChapterProposals: Array<{
    angle: 'desire' | 'cost' | 'information_gap';
    pitch: string;
    cliches: Array<{ text: string; why: string }>;
    contract: ChapterContract;
  }>;
  sampleDraft: SampleDraftData;
}

export const TASTE_MODIFIERS = {
  concepts: [
    '更爽快杀伐',
    '悬疑反转更强',
    '江湖烟火气更浓',
    '反套路脑洞再大点',
  ],
  world: [
    '加一个宿命强敌',
    '人物关系更剑拔弩张',
    '把代价和限制写更狠',
    '换一套性格更鲜活的班底',
  ],
  style: [
    '换一幕生死对峙再试三段',
    '来点冷幽默和反差感',
    '再干脆利落一点',
  ],
  outline: [
    '前三章节奏再快一倍',
    '开局直接上生死危机',
    '悬念钩子铺得更密',
  ],
  chapter: [
    '冲突再激烈一点',
    '爆一个意外反转',
    '多写人物交锋拉扯',
    '节奏放缓蓄力铺垫',
  ],
} as const;

/**
 * 预览模式下点击口味标签时，确定性地旋转/切换推荐顺序，立即给出视觉与情绪正反馈。
 */
export function applyTasteRemix<T>(items: T[], tag: string): T[] {
  if (items.length <= 1 || !tag) return items;
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  }
  const shift = (hash % (items.length - 1)) + 1;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

export const TRACK_SPARKS: TrackSparkPack[] = [
  /* ──────────────────────────── 1. 武侠江湖 ──────────────────────────── */
  {
    id: 'wuxia',
    label: '武侠江湖',
    tagline: '刀光、旧账、规矩与人心',
    hooks: [
      '名剑噬主记忆',
      '满门忠烈实为骗局',
      '瞎眼铸剑师听声辨杀意',
      '替死人走最后一趟镖',
      '师父遗物引全江湖追杀',
    ],
    concepts: [
      {
        title: '玄剑',
        logline: '每一把名剑死前都记着最后一剑——少年守炉人拔出断剑，看见师父当年其实死在掌门背后那一刀。',
        protagonist: '陆沉',
        desire: '借十二柄名剑的残忆，查清师父遇害当夜究竟是谁开了宗门铁闸',
        coreConflict: '越借用名剑残忆武功越强，可自己的真实记忆会被剑主旧怨一寸寸顶掉',
        engine: '每寻回一柄流失名剑就能拼出一段旧案拼图，也多背一条剑主未了的血债与一位护剑仇家',
        differentiators: ['“借剑记”双刃剑代价机制，破局全靠取舍', '悬疑侦探味融进冷硬江湖，每卷翻盘一次'],
        risks: ['需要控好残忆信息投放，别过早把主谋底牌摊开'],
      },
      {
        title: '借剑录',
        logline: '天下第一剑庄的废柴小厮，靠典当别人“不敢拔的剑”替死人讨最后一笔公道债。',
        protagonist: '沈砚',
        desire: '还清师门留下的九张剑契，赎回被扣在六扇门的妹妹',
        coreConflict: '剑契每兑现一笔就得罪一座名门，债主们都想先一步毁剑灭口',
        engine: '一剑一案一江湖恩怨，从边城小铺一路撬动朝廷与武林盟的百年暗账',
        differentiators: ['开局市井烟火足，反差打脸爽点来得快', '单元奇案串主线，长篇不容易写腻'],
        risks: ['单案收尾要干脆，避免支线拖慢主线紧迫感'],
      },
      {
        title: '听铁',
        logline: '盲眼铸剑少年能从铁鸣里听出谁动了杀心——那夜他听见前来拜寿的十二位宗师，个个袖中藏着杀意。',
        protagonist: '顾清寒',
        desire: '在全江湖抢着灭他口之前，亲手铸出一把压住乱世的真剑',
        coreConflict: '他不能杀人，一旦沾血耳朵就会聋；可身边每个人都在逼他拔剑',
        engine: '听力辨人心构成天然信息差，每一次打铁与试剑都是无声的心理博弈',
        differentiators: ['无双听觉制造极致信息差，对话张力拉满', '克制而狠辣，情绪后劲强'],
        risks: ['打斗场面需多写听感与地形，避免变成站桩解说'],
      },
    ],
    world: {
      premise: '十八年前名剑大会失守并非魔教夜袭，而是三大名门联手做局吞了铸剑谷的玄铁母矿，师父宁折不屈被掌门暗中灭口。',
      endingDirection: '陆沉集齐最后三柄残剑还原真相，在论剑台当众斩断旧名门虚伪剑碑，宁可忘掉自己也要守住普通人的刀锋公道。',
      powerSystem: {
        name: '剑境',
        levels: [
          { name: '闻铁', meaning: '能辨兵刃成色与发力起手，硬拼不过寻常老江湖。' },
          { name: '通锋', meaning: '真气附锋三寸，可与一门长老正面拆招，但怕毒与合围。' },
          { name: '借意', meaning: '唤醒名剑残忆短时借得旧主一招，用一次丢一段自身小记忆。' },
          { name: '无锋', meaning: '草木皆可作剑，心志稍乱便会反噬经脉。' },
        ],
      },
      rules: [
        { category: '名剑铁律', text: '借用名剑残忆超过三息，必须用一段自己的真实记忆抵债', boundary: '无代价连续借招', cost: '先忘琐事，后忘亲人姓名', authorOnly: false },
        { category: '江湖规矩', text: '论剑台上凡立过生死状的决斗，朝廷六扇门不得插手', boundary: '官府擅自截杀台上胜者', cost: '天下武林共起反抗', authorOnly: false },
        { category: '宗门暗规', text: '三大掌门共持一把玄铁密钥，少一人便打不开地库暗账', boundary: '单人擅自取账', cost: '其余两派立刻联手诛杀', authorOnly: true },
      ],
      entities: [
        {
          key: 'lu',
          type: 'character',
          name: '陆沉',
          tier: 'core',
          aliases: ['守炉小子'],
          secretAliases: [],
          profile: {
            role: '主角',
            desire: '查清师父遇害真相',
            fear: '哪天把师父教他的最后一句遗言也忘了',
            flaw: '嘴上冷静，见不得弱者被名门欺压',
            speech: {
              habits: ['句短利落', '常用炉火与铁器打比方'],
              avoids: ['不愿直提师父怎么死的'],
              liesBy: '反问对方刚才的话，岔开自己',
              samples: [
                '剑会说谎，铁上的裂口不会。',
                '你想借这把剑可以，先把你欠的那条命报个价。',
                '我不是信他，我只是不信你们这帮急着毁剑的人。',
              ],
            },
          },
          description: '铸剑炉边守了三年的少年，话少手稳。',
          secretNotes: '他腕上疤痕是当年师父推开他时留下的。',
        },
        {
          key: 'yue',
          type: 'character',
          name: '岳松涛',
          tier: 'core',
          aliases: ['岳掌门'],
          secretAliases: ['灰蓑客'],
          profile: {
            role: '宗门掌门 / 暗中对手',
            desire: '保住宗门百年体面与玄铁矿脉',
            fear: '当年背后那一刀被天下人看见',
            flaw: '极度爱惜羽毛，越心虚越爱讲大道理',
            speech: {
              habits: ['语速缓慢，喜用“江湖大局”压人'],
              avoids: ['绝不提十八年前铸剑谷那场大火'],
              liesBy: '先夸对方重情重义，再顺势递出致命条件',
              samples: [
                '年轻人重情是好事，可别为一柄死人的破铁，毁了整座山的清誉。',
                '有些旧账翻开，先流血的不是仇人，是你身边的人。',
                '茶凉了就换一盏，何必硬喝苦水。',
              ],
            },
          },
          description: '名满江南的清岚剑派掌门，素来温和爱护后辈。',
          secretNotes: '正是十八年前在背后刺杀陆沉师父的灰蓑客。',
        },
        {
          key: 'su',
          type: 'character',
          name: '苏挽月',
          tier: 'core',
          aliases: ['苏姑娘'],
          secretAliases: [],
          profile: {
            role: '女捕快 / 关键盟友',
            desire: '查清失踪兄长与六扇门旧档的关系',
            fear: '查到底发现兄长自己也是共犯',
            flaw: '护短且不肯欠人情',
            speech: {
              habits: ['咬字清脆，爱直接甩证据'],
              avoids: ['不愿承认自己也害怕官场暗算'],
              liesBy: '面不改色地把公事说成私事',
              samples: [
                '你负责拔剑，我负责把口供钉死在卷宗里。',
                '别拿江湖规矩搪塞我，人死了就得有下落。',
                '这碗面钱算我的，下次别再拿命替我挡暗器。',
              ],
            },
          },
          description: '六扇门年轻捕快，眼神利，手里总攥着本发黄卷宗。',
          secretNotes: '',
        },
        {
          key: 'han',
          type: 'character',
          name: '韩铁衣',
          tier: 'important',
          aliases: ['老韩'],
          secretAliases: [],
          profile: {
            role: '独眼铁匠 / 亦师亦友',
            desire: '看陆沉平安走出这座城',
            fear: '陆沉重蹈师父当年宁折不弯的老路',
            flaw: '酗酒，关键时刻嘴硬心软',
            speech: {
              habits: ['粗声粗气，动辄嫌年轻人手笨'],
              avoids: ['不提自己眼睛是怎么熏瞎的'],
              liesBy: '故意骂人把人支开',
              samples: [
                '手抖什么？炉火还没旺过你那点破脾气！',
                '听老头子一句，天亮就出城，别回头看这破炉子。',
                '好钢都得挨砸，人也一样。',
              ],
            },
          },
          description: '城南打铁铺的独眼老匠，常年揣着一只锡酒壶。',
          secretNotes: '曾是铸剑谷暗哨幸存者，故意装瞎躲了十几年。',
        },
        {
          key: 'sword',
          type: 'item',
          name: '残霄剑',
          tier: 'important',
          aliases: ['断刃'],
          secretAliases: [],
          profile: null,
          description: '炉底刨出的半截黑铁断剑，剑格内刻着一道细小缺口。',
          secretNotes: '断口处正卡着灰蓑客当年佩饰的一片碎玉。',
        },
        {
          key: 'forge',
          type: 'location',
          name: '铸剑旧炉',
          tier: 'secondary',
          aliases: ['炉房'],
          secretAliases: [],
          profile: null,
          description: '清岚山脚半废弃的青砖炉房，终年弥漫着炭灰与铁锈味。',
          secretNotes: '',
        },
      ],
      initialStates: [
        { entityKey: 'lu', attribute: 'realm', slot: '', value: '闻铁', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'sword', attribute: 'holder', slot: '', value: '陆沉', valueNum: null, objectKey: 'lu', authorOnly: false },
        { entityKey: 'yue', attribute: 'location', slot: '', value: '清岚主峰', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'lu', toKey: 'yue', attribute: 'trust', value: '敬重这位一直照顾他的掌门', score: 2, authorOnly: false },
        { fromKey: 'yue', toKey: 'lu', attribute: 'hostility', value: '暗中忌惮陆沉查到旧剑', score: 2, authorOnly: true },
      ],
      secrets: [
        {
          text: '岳松涛就是当年在背后偷袭师父的灰蓑客',
          truth: 'true',
          topicKeys: ['yue'],
          knownByKeys: ['yue'],
          revealsAlias: { entityKey: 'yue', alias: '灰蓑客' },
        },
      ],
    },
    styles: [
      {
        name: '冷硬快刀流',
        traits: ['多用短句', '动作直写结果', '环境只挑最锋利的一两笔', '少抒情多压迫'],
        sample: '雨砸在青瓦上，碎成一片乱响。陆沉没抬头，拇指贴着断剑冰凉的豁口滑过去。\n剑锋忽然发烫。\n下一瞬，炭火味退干净了，鼻端只剩铁锈和血。他看见一扇缓缓合上的铁闸，闸后站着一只灰扑扑的蓑衣袖口，一刀捅进了师父后心。\n陆沉猛地松手，断剑哐当砸进灰堆。掌心渗出血，他却死死盯着门外那盏刚亮起来的灯笼。\n有人听见动静了。而且对方走得很稳，不像是来查炉火的。',
      },
      {
        name: '古韵烟火流',
        traits: ['句式张弛有度', '注重市井器物细节', '人物对白带江湖机锋', '留白有余味'],
        sample: '炉房里的最后一炉炭还没熄，老韩把酒壶搁在铁砧上，斜眼睨着陆沉手里那截黑漆漆的破铁。\n“清岚山下的水养人，也埋人。”老韩打了个酒嗝，“你师父当年就是手太直，打出来的剑直，说出来的话也直，结果呢？炉子冷了三年，没人替他烧过一张纸。”\n陆沉用粗布慢条斯理地擦着剑格上的炭灰，笑了笑：“掌门年年清明都来上香。”\n老韩没接话，抄起火钳把一块烧红的熟铁猛地按进冷水桶。嗤啦一声白雾炸开，遮住了两张脸。\n雾气里，老匠人的声音低得几乎听不见：“上香的人里，往往就有递刀的那个。”',
      },
      {
        name: '高张力悬疑流',
        traits: ['信息差紧绷', '善用细节破绽推动反转', '每一段都留小钩子', '节奏紧逼'],
        sample: '苏挽月把那张泛黄的验尸单拍在砧板上，指尖点着最底下那一行被墨涂黑的批注。\n“十八年前铸剑谷大火，卷宗上写的是你师父力战魔教三人，正胸中掌而亡。”她抬起眼，声音压得极低，“可昨夜我在旧库夹层里，翻出了一份没来得及烧掉的初验单——伤在后心，宽三寸，是清岚剑法‘回风折柳’的收锋口。”\n陆沉擦剑的手停在半空。\n炉房外忽然响起三下整齐的叩门声。掌门的声音温和地传进来：“沉儿，这么晚还开着炉，可是缺炭了？”\n苏挽月瞬间把手按上腰间刀柄，陆沉却冲她微微摇头，把断剑踢进了脚边炭灰。\n他微笑着走去拉门：“掌门怎么亲自下来了？”',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 炉底残锋', goal: '唤醒第一柄名剑残忆，撕开宗门完美假面一角', gainLoss: '得苏挽月同盟与残霄剑，失安稳容身之所与一段童年记忆', endState: '陆沉被迫连夜下山，成为名门通缉的“窃剑叛徒”' },
        { title: '第二卷 江南剑债', goal: '沿名剑线索连破三桩旧案，集齐玄铁母矿真相拼图', gainLoss: '名声鹊起也结下死敌，岳松涛暴露灰蓑客真身', endState: '陆沉当众拆穿第一派，却陷入三大名门合围' },
        { title: '第三卷 无锋论剑', goal: '在天下论剑台当众亮出旧账，重立江湖公道', gainLoss: '以几乎忘却自我的代价护住铸剑旧约', endState: '旧剑碑断，江湖再无一言堂' },
      ],
      plotlines: [
        { title: '师父死因追查', kind: 'mystery', description: '从残霄剑豁口出发，逐层揭开十八年前铁闸背刺案。', secretNotes: '岳松涛是主凶之一，另外两派掌门各有把柄。' },
        { title: '忘我之代价', kind: 'growth', description: '陆沉每次借剑破局都在流失自己的过往记忆。', secretNotes: '最终他会忘记为何出发，靠苏挽月留下的账本找回初心。' },
        { title: '六扇门暗卷', kind: 'conflict', description: '苏挽月追查兄长下落，与江湖暗账正面碰撞。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '残霄剑格里的碎玉', description: '断剑卡槽里嵌着一片看不出来历的青玉碎屑。', secretAnswer: '岳松涛当年佩戴的玉带扣残片，可一锤定音。', importance: 3, plantInVolume: 1, resolveInVolume: 2 },
        { type: 'promise', title: '老韩藏起的铁酒壶', description: '壶底刻着几行奇怪的数字。', secretAnswer: '那是其余几柄名剑埋藏的暗桩坐标。', importance: 2, plantInVolume: 1, resolveInVolume: 2 },
      ],
    },
    units: {
      units: [
        {
          title: '断剑初鸣',
          goal: '从残霄剑残忆中活过宗门第一轮试探并下山',
          obstacle: '掌门微笑施压、执事夜半搜炉',
          climax: '暴雨夜论剑坪借出第一剑逼退强敌',
          outcome: '携断剑与苏挽月结伴下山，正式踏入江湖暗局',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'reveal', text: '拔剑看见后心背刺残忆' },
            { position: '第3章', type: 'victory', text: '首次借剑反制夜袭执事' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '炉底第一声鸣', beat: '陆沉清理旧炉刨出残霄断剑，触碰瞬间看见师父背后中刀的残忆，门外却响起查夜脚步声。', isKey: true },
        { title: '验尸单上的墨', beat: '女捕快苏挽月携残缺旧档夜访炉房，两人在掌门突至的茶局里联手演戏瞒过搜查。', isKey: true },
        { title: '第一次借剑', beat: '执事带人围堵铸剑房欲强夺断剑，陆沉被迫借用残霄三息反杀脱身，却瞬间忘掉了母亲的小名。', isKey: true },
        { title: '铁壶里的暗字', beat: '老韩砸开铁酒壶底交出地图，独自留下断后逼陆沉连夜逃出清岚山。', isKey: false },
        { title: '雨夜青石渡', beat: '二人被六扇门暗哨截在渡口，陆沉首次发现官府内部有人也在急着毁掉那份旧案。', isKey: false },
        { title: '第一笔剑债', beat: '逃入江南小镇茶楼，一名断臂刀客认出残霄剑豁口，开出用一条线索换一次出手的条件。', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '陆沉不肯把师父留下的旧剑交出去，主动冒险以掌心血开锋，先一步看见惊天残忆',
        cliches: [{ text: '反派大喊交出宝剑', why: '太脸谱化' }, { text: '掉下悬崖捡绝世秘籍', why: '老掉牙' }, { text: '长老当场自爆阴谋', why: '降智' }],
        contract: {
          title: '炉底第一声鸣',
          summary: '宗门宣布明日封炉清理旧铁，陆沉不愿师父遗物被熔，连夜刨炉挖出残霄断剑并触发残忆，随即听见门外熟悉脚步声。',
          change: '陆沉唤醒残霄剑并知晓师父实为背后遇刺',
          price: '左手掌心划伤且遗忘了一段童年小事',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }], goal: '在封炉前保住师父旧物', conflict: '炉渣埋死且时间紧迫', turn: '挖出残霄断剑并看见背刺残忆', directives: ['突出炉火温度骤降与铁锈血味', '只写灰蓑袖口，绝不点破是谁'], targetChars: 1500 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }, { entity: 'E2', as: '' }], goal: '藏好断剑不动声色应付查夜', conflict: '岳松涛笑里藏刀的试探', turn: '陆沉强装恭顺送走掌门，决心追查', directives: ['写掌门话里带软刀，别写他心虚'], targetChars: 1500 },
          ],
          hook: { type: 'mystery_object', text: '掌门走后，陆沉在剑格缝隙里抠出半片微温的青玉' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '只写抠出带纹路的碎玉，不说明主人是谁' }],
          entities: ['E1', 'E2', 'E5', 'E6'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['绝不能暗示或写出岳松涛就是灰蓑客'],
          authorNotes: '开篇第一钩：表面温和的掌门与残忆里的灰蓑袖口形成极强反差。',
        },
      },
      {
        angle: 'cost',
        pitch: '刚出土的断剑当场暴走反噬，陆沉为了护住炉房里醉倒的老韩强行握剑三息，换来一条惊人真相',
        cliches: [{ text: '反派大喊交出宝剑', why: '太脸谱化' }, { text: '掉下悬崖捡绝世秘籍', why: '老掉牙' }, { text: '长老当场自爆阴谋', why: '降智' }],
        contract: {
          title: '三息抵一念',
          summary: '黑衣夜探者悄然潜入铸剑炉房，陆沉为护老韩强握残霄断剑三息逼退来客，当场目睹残忆并首次付出了失忆代价。',
          change: '残霄剑正式认主并立下“借剑丢记忆”铁律',
          price: '陆沉当场忘掉自己七岁前在山村的一段回忆',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }, { entity: 'E4', as: '' }], goal: '拦住夜探铸剑房的不速之客', conflict: '实力悬殊且老韩昏睡在侧', turn: '硬握断剑三息逼退来人并闪回背刺画面', directives: ['突出三息借剑后大脑短暂空白的惊悚感'], targetChars: 1800 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }, { entity: 'E4', as: '' }], goal: '弄清刚才脑海里闪过的是什么', conflict: '老韩脸色大变不肯细说', turn: '老韩第一次叮嘱他连夜离山', directives: ['写老韩手抖着倒洒了酒'], targetChars: 1200 },
          ],
          hook: { type: 'countdown', text: '老韩低声说：“你最多还有三天。”' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '剑格处留下一点磕碰出的玉屑' }],
          entities: ['E1', 'E4', 'E5', 'E6'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要揭露黑衣夜探者后台是谁'],
          authorNotes: '开篇直接上战斗与代价，节奏极快。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '女捕快苏挽月带着一份对不上的旧验尸单撞门而来，两人一边互相防备试探，一边发现真相就在门外',
        cliches: [{ text: '反派大喊交出宝剑', why: '太脸谱化' }, { text: '掉下悬崖捡绝世秘籍', why: '老掉牙' }, { text: '长老当场自爆阴谋', why: '降智' }],
        contract: {
          title: '门外有人敲茶',
          summary: '苏挽月奉暗令前来核查铸剑谷旧物，陆沉误以为她是宗门派来试探的细作，两人交锋试探间残霄剑骤然发出铮鸣。',
          change: '主角与女捕快建立脆弱的互相利用关系',
          price: '陆沉暴露了断剑已在自己手里的事实',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }], goal: '打发掉突然闯入的年轻捕快', conflict: '苏挽月拿出一张反常的验尸抄本', turn: '断剑自鸣，残忆一闪而过', directives: ['对话要互相留一手，信息差拉满'], targetChars: 1800 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '铸剑旧炉', characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }], goal: '在掌门靠近前收起所有证据', conflict: '门外传来的敲门声太近太突然', turn: '两人默契演戏先过第一关', directives: ['结尾停在拉开门的一瞬'], targetChars: 1200 },
          ],
          hook: { type: 'interrupted_action', text: '门开了，温热茶香里，掌门笑眯眯问他“缺不缺炭”' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '苏挽月顺口提到凶器豁口像半片玉' }],
          entities: ['E1', 'E2', 'E3', 'E5', 'E6'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要写明岳松涛的真实身份'],
          authorNotes: '用强悬疑对话拉住读者翻页。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '明日封炉的告示刚贴上木门，雨就砸了下来，密得像一把撒不完的铁砂。',
          '陆沉没点大灯，只在铁砧边搁了半截牛油烛。他跪在冷硬的炉灰里，用断柄火钳一下一下往深处扒。灰烬底下已经凉了三年，可指节触到最底那层青砖时，掌心忽然传来一阵细微的震颤。',
          '他扒开最后一把炭渣，拖出半截黑漆漆的断剑。剑身只剩尺半，剑格处崩出一道细小的三角豁口，像曾被人硬生生磕断过什么。',
          '陆沉刚想擦去锈泥，左手拇指不小心划过了豁口。一滴血珠渗进去的瞬间，陆沉不禁感到一股说不出的五味杂陈，冷汗刷地浸透了后背。',
          '炉房里的炭火味退得干干净净，鼻端只剩湿泥与滚烫的铁锈血腥。他看见一扇缓缓落下的铁闸，闸后闪出半截灰扑扑的蓑衣袖口，一柄薄锋贴着风声，无声无息捅进了师父的后心。',
          '画面咔嚓碎裂。陆沉猛地松手，断剑哐当砸进灰堆，震起一层呛人的灰雾。他大口喘着气，正想回忆刚才那道剑路，却忽然怔住——师父死前塞进他怀里的那枚旧铜钱，原本是什么花纹，他竟然怎么也想不起来了。',
          '就在这时，门外青石板上响起三下极其稳当的叩门声。',
          '“沉儿，雨大湿寒，这么晚还开着炉，可是缺炭了？”岳松涛温和的声音隔着门板渗进来，连呼吸都像山巅的松风一样从容。',
          '陆沉眼神一沉，脚尖一挑，不动声色地把断剑埋进炭灰最深处，顺手抹干掌心的血渍。他拉开门，脸上已挂起守炉人惯有的憨厚神情：“回掌门，明日要封炉，弟子收拾一下旧灰。”',
          '岳松涛笑着递过一把油纸伞，目光随意扫过黑漆漆的炉口，停了一瞬，才道：“炉冷了便冷了吧，人得往前看。那些废铁明日执事会统一化掉，你早些歇着。”',
          '送走那盏远去的白灯笼，陆沉缓缓合上门，重新跪回炉灰里拔出断剑。借着微弱烛光，他用指甲从剑格那道三角豁口里，抠出了半片沾着陈年铁锈、却隐约泛温的青玉碎屑。',
        ].join('\n'),
        [
          '“明日辰时封炉，旧铁全数回熔。”执事收起朱笔，临走前连多看陆沉一眼都懒得施舍。',
          '门闩刚落，陆沉就把外袍袖口挽到了手肘。清岚山脚冷得早，炉房三年没开旺火，炭灰结得比硬土还瓷实。他心里清楚，掌门要熔的从来不是几块废铁，而是师父留在炉底最后那点没烧干净的东西。',
          '铁铲磕到青砖底下那声轻响，脆得不像石头。陆沉屏住呼吸，蹲身刨出半截残霄剑。剑身暗哑无光，握进掌心却沉得像一块刚沉底的寒冰。',
          '指腹擦过豁口，血丝渗入铁纹。天地骤然一黑——雨幕里，师父站在铸剑谷铁闸前拼死顶住千斤铜索，背后却缓缓走出一道披着灰蓑的影子。那人递出的一剑又轻又稳，根本不像是魔教的招数。',
          '轰！陆沉狠狠撞在砖墙上，冷汗顺着下颌滴进灰堆。等呼吸平复，他猛然发觉自己竟忘了小时候在山下学打铁时，师父给他买的第一个烧饼是在哪条街。',
          '门外灯笼的光影忽然切过窗纸。岳松涛温润的声音贴着门缝送进来：“沉儿，还没歇着？”',
          '陆沉飞快把断剑压进冷水桶底，抬手拉开木门，笑得一派老实：“掌门怎亲自下来了？”',
          '岳松涛负手站在檐下，轻叹一声：“这炉子守了三年，辛苦你了。明日封炉，你随我回主峰听用吧。”话音温和，目光却在水桶边缘停了半息。',
          '待脚步声彻底隐入雨幕，陆沉捞起断剑，剑格深处叮地滚出半片青翠的碎玉。他攥紧那片碎玉，抬眼望向主峰亮着灯的阁楼。',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '高频套话',
          severity: 'warning',
          message: '检测到“不禁”“五味杂陈”等偏虚的心理套话，改成具体的生理反应或动作会更有冷硬江湖味。',
          quote: '陆沉不禁感到一股说不出的五味杂陈，冷汗刷地浸透了后背。',
          para: 4,
          evidence: [],
          suggestion: '删去抽象情绪词，直接写刺痛、血液发烫或手背青筋的细节。',
          fixOptions: [
            {
              text: '陆沉刚想擦去锈泥，左手拇指不小心划过了豁口。血珠刚渗进去，铁纹骤然发烫，刺骨寒意顺着臂骨直窜天灵，冷汗刷地浸透了后背。',
              note: '冷硬动作版（推荐）',
            },
            {
              text: '陆沉刚想擦去锈泥，左手拇指不小心划过了豁口。铁锈吸了血，发出一声极轻的嗡鸣，他指节一僵，后背瞬间被冷汗洇湿。',
              note: '克制悬疑版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '记忆代价连贯性',
          severity: 'info',
          message: '这一段写到了“旧铜钱记忆丢失”，建议明确这次只触碰一息就丢了小事，为后文“三息失忆铁律”埋下清晰刻度。',
          quote: '他大口喘着气，正想回忆刚才那道剑路，却忽然怔住——师父死前塞进他怀里的那枚旧铜钱，原本是什么花纹，他竟然怎么也想不起来了。',
          para: 6,
          evidence: [],
          suggestion: '补充“不过一瞬接触”的时间锚点，让代价规则更震撼。',
          fixOptions: [
            {
              text: '画面咔嚓碎裂。陆沉猛地松手，断剑哐当砸进灰堆，震起一层呛人的灰雾。不过沾血一瞬，他大口喘着气，却忽然怔住——师父死前塞进他怀里的那枚旧铜钱，原本是什么花纹，竟已被生生剜得一干二净。',
              note: '强化代价刻度',
            },
            {
              text: '画面咔嚓碎裂。陆沉猛地松手，断剑哐当砸进灰堆，灰雾呛得他咳了两声。只这一眼，他便像被人抽走一小页账簿，连师父那枚旧铜钱上的纹路也再想不起半分。',
              note: '比喻更贴合人设',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '陆沉在铸剑旧炉底挖出残霄断剑，血染豁口触发残忆', evidence_quote: '他扒开最后一把炭渣，拖出半截黑漆漆的断剑。', evidence_para: 3, risk: 'low' },
          { kind: 'knowledge', summary: '陆沉得知师父当年并非正胸中掌，而是被人从背后刺杀（凶手仅见灰蓑袖口）', evidence_quote: '闸后闪出半截灰扑扑的蓑衣袖口，一柄薄锋贴着风声，无声无息捅进了师父的后心。', evidence_para: 5, risk: 'high' },
          { kind: 'state', summary: '陆沉首次付出借剑代价：遗忘了师父旧铜钱上的花纹', evidence_quote: '师父死前塞进他怀里的那枚旧铜钱，原本是什么花纹，他竟然怎么也想不起来了。', evidence_para: 6, risk: 'medium' },
          { kind: 'thread', summary: '埋下伏笔：剑格三角豁口里藏着半片微温青玉碎屑', evidence_quote: '抠出了半片沾着陈年铁锈、却隐约泛温的青玉碎屑。', evidence_para: 11, risk: 'high' },
        ],
        newEntities: [
          { name: '半片青玉碎屑', type: 'item', description: '卡在残霄剑格三角豁口内的神秘青玉残片，触手隐约发温。' },
        ],
      },
    },
  },

  /* ──────────────────────────── 2. 东方玄幻 ──────────────────────────── */
  {
    id: 'xuanhuan',
    label: '东方玄幻',
    tagline: '逆袭、规则、宗门与天命',
    hooks: [
      '废灵根其实能吞天劫',
      '全宗门只有我听见法宝吐槽',
      '死一次才能突破一阶',
      '签了十年死契的守墓弟子',
      '师姐其实来自三百年后',
    ],
    concepts: [
      {
        title: '葬器师',
        logline: '全宗门都骂我灵根报废只配看管废器坟——直到那夜，十万柄被丢掉的残破法宝同时冲我喊了一声“前辈”。',
        protagonist: '陈烬',
        desire: '修好埋在坟山最深处的那尊裂口青铜炉，弄清宗门为何每年偷偷埋掉三百件顶阶法宝',
        coreConflict: '每修复一件残器就能借得器灵巅峰一击，可法宝越凶越容易吸引天劫提前劈下来',
        engine: '一座废器坟就是一个隐藏宗门军火库，修一件强一截，同时掀开一段大能殒落的丑闻',
        differentiators: ['全宗嫌弃的废器坟其实是主角私家宝库，反差爽感极强', '法宝各有脾气嘴毒护短，读起来自带笑点'],
        risks: ['控制器灵出场数量，重点写活两三个主力搭档'],
      },
      {
        title: '借命登仙',
        logline: '别人修仙靠悟道，我修仙靠“死一次突破一阶”——前提是死前必须先还清上一个自己的执念。',
        protagonist: '宁折',
        desire: '在第九次死局到来之前，找到那个在每次轮回里都偷偷替他挡刀的陌生女人',
        coreConflict: '每次假死重修都会丢掉一段修为外的因果，越往上走，认识他的人越少',
        engine: '别人不敢接的死局他主动往里闯，把绝境当经验包，同时追查幕后篡改命格的黑手',
        differentiators: ['把“作死破局”变成高智商算计，章章有反杀', '强情感暗线拉住长线留存'],
        risks: ['复活规则代价必须钉死，不能让读者觉得没有紧张感'],
      },
      {
        title: '听器',
        logline: '测灵石炸了，我没觉醒灵根，却听见了掌门本命仙剑在骂：“这老东西昨晚又偷吃了护山灵丹。”',
        protagonist: '白景',
        desire: '靠偷听法宝和丹炉的心声，在吃人的大宗门里一路混成最不能惹的幕后庄家',
        coreConflict: '知道太多大能法宝的丑事，一旦露馅全山长老会联手把他炼成丹',
        engine: '天然全知情报差 + 嘴贱器灵互怼，把严肃修仙写得又爽又上头',
        differentiators: ['开篇三百字就爆笑又抓人', '轻喜剧包裹严密权谋暗战'],
        risks: ['别只顾抖包袱，主线危机要持续压迫'],
      },
    ],
    world: {
      premise: '青云宗每年“葬毁”的顶阶法宝并非寿元耗尽，而是长老会为掩盖当年围杀开山祖师的裂痕证据，把沾染祖师剑意的器灵全数镇进了废器坟。',
      endingDirection: '陈烬以凡人之躯唤醒坟山万器共鸣，当众重铸裂口青铜炉，撕碎仙门“以器养权”的千年骗局，重开人人皆可契器的修行新法。',
      powerSystem: {
        name: '器脉四境',
        levels: [
          { name: '辨锈', meaning: '能听见残器残存的执念低语，肉身尚弱于炼体修士。' },
          { name: '引灵', meaning: '以自身气血短暂唤醒一柄残器本能，撑不过十息。' },
          { name: '铸心', meaning: '与器灵立契共生，越级硬撼金丹大修，但器碎人伤。' },
          { name: '开炉', meaning: '可重塑天地法则之器，代价是每铸一尊便折寿十年。' },
        ],
      },
      rules: [
        { category: '坟山铁律', text: '唤醒残器前必须替它补齐一道缺口，强行驱使会遭器怨反噬', boundary: '无条件驱使高阶残器', cost: '气血倒流，轻则废手重则爆体', authorOnly: false },
        { category: '天劫规矩', text: '重铸的器物每高出一个大阶位，天劫就会提前三年落在这座山上', boundary: '悄无声息批量量产仙器', cost: '雷云锁定全宗引来灭顶之灾', authorOnly: false },
        { category: '宗门暗规', text: '凡听见青铜炉原声的守坟弟子，须在三日内秘密送去炼魂井', boundary: '守坟人私自触碰主炉', cost: '大长老亲自出手抹除神魂', authorOnly: true },
      ],
      entities: [
        {
          key: 'chen',
          type: 'character',
          name: '陈烬',
          tier: 'core',
          aliases: ['守坟哑巴'],
          secretAliases: [],
          profile: {
            role: '主角',
            desire: '靠修器活出人样，掀翻踩过自己的宗门规矩',
            fear: '坟山里真正救过自己的那尊器灵有一天彻底沉睡',
            flaw: '表面怂得像块炭，算准胜算后下手比谁都狠',
            speech: {
              habits: ['爱跟破铜烂铁讲道理', '遇到威胁先算维修账'],
              avoids: ['不愿承认自己天生没灵根'],
              liesBy: '装作耳背听不清，反手把对手底细套出来',
              samples: [
                '长老您先别急着斩我，您腰里那把飞剑刚说自己剑柄松了。',
                '好东西扔进坟里不叫废了，叫没遇上懂行的人。',
                '这一锤下去不修剑，修规矩。',
              ],
            },
          },
          description: '在废器坟守了三年的外门废灵根杂役，指节沾满铜绿与铁锈。',
          secretNotes: '他体内没有废灵根，而是罕见的先天器脉，专吞雷劫余韵。',
        },
        {
          key: 'zhao',
          type: 'character',
          name: '赵玄机',
          tier: 'core',
          aliases: ['赵大长老'],
          secretAliases: ['镇炉人'],
          profile: {
            role: '内门大长老 / 幕后黑手',
            desire: '死守器坟秘密，借宗门气运冲刺化神',
            fear: '青铜炉底当年留下的那道弑师掌印曝光',
            flaw: '迷信位阶碾压，最看不起杂役蝼蚁',
            speech: {
              habits: ['开口闭口“天序”“规矩”'],
              avoids: ['绝口不提上一任掌教为何失踪'],
              liesBy: '把谋害说成“顺应天道折损”',
              samples: [
                '器废了就该进坟，人废了就该认命。',
                '青云宗千年底蕴，容不得一个擦锈的杂役翻旧账。',
                '替我把坟山南角再加三道封符，就说有魔气渗漏。',
              ],
            },
          },
          description: '青云宗刑法与器阁总执掌，白须如霜，威仪极重。',
          secretNotes: '正是三百年前联合篡位、封印开山青铜炉的镇炉人。',
        },
        {
          key: 'lin',
          type: 'character',
          name: '林栖梧',
          tier: 'core',
          aliases: ['林师姐'],
          secretAliases: [],
          profile: {
            role: '剑峰天才师姐 / 破局搭档',
            desire: '找出本命剑越来越冷、甚至抗拒自己的原因',
            fear: '自己一直信仰的剑峰传承其实是偷来的',
            flaw: '骨子里太骄傲，认错比挨刀还难',
            speech: {
              habits: ['干脆利落，说话带着剑修的直'],
              avoids: ['不愿在陈烬面前承认自己吃过亏'],
              liesBy: '把关心说成“顺路检验”',
              samples: [
                '你再敢拿我这把剑当凿子使，我就连你一块削了。',
                '……行吧，刚才是你说对了，剑穗确实缠反了。',
                '他们动不了你。只要我还站在这儿。',
              ],
            },
          },
          description: '宗门公认的下一代剑道魁首，总抱一柄暗纹冰剑。',
          secretNotes: '',
        },
        {
          key: 'hammer',
          type: 'item',
          name: '缺牙铁锤',
          tier: 'important',
          aliases: ['老缺'],
          secretAliases: [],
          profile: {
            role: '毒舌残器器灵',
            desire: '重新砸碎天下最硬的那块玄仙石',
            fear: '再被塞回臭泥坑里无人理睬',
            flaw: '嘴碎爱挑衅，经常把主角架到风口浪尖',
            speech: {
              habits: ['动辄管陈烬叫“小铁匠”', '总嫌别人法宝是劣质货'],
              avoids: ['不提自己为什么缺了一颗锤牙'],
              liesBy: '吹牛夸大自己当年有多威风',
              samples: [
                '小子，你后面那位筑基期腰间挂的哪是飞剑？那明明是根烧火棍！',
                '别躲了，砸它！碎了算老子的！',
                '哼，刚才要不是本座替你挡了那道雷，你早成烤红薯了。',
              ],
            },
          },
          description: '从坟堆边缘刨出的半截黑铁小锤，锤角缺了一块。',
          secretNotes: '曾是开山祖师亲手执掌的炼天锤核心碎片。',
        },
      ],
      initialStates: [
        { entityKey: 'chen', attribute: 'realm', slot: '', value: '辨锈', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'hammer', attribute: 'holder', slot: '', value: '陈烬', valueNum: null, objectKey: 'chen', authorOnly: false },
        { entityKey: 'zhao', attribute: 'location', slot: '', value: '器阁主殿', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'chen', toKey: 'lin', attribute: 'trust', value: '互相试探但暗生默契', score: 1, authorOnly: false },
        { fromKey: 'zhao', toKey: 'chen', attribute: 'hostility', value: '视其为随时可抹除的蝼蚁', score: 3, authorOnly: true },
      ],
      secrets: [
        {
          text: '赵玄机就是当年暗中篡改封符、镇压青铜炉的镇炉人',
          truth: 'true',
          topicKeys: ['zhao'],
          knownByKeys: ['zhao'],
          revealsAlias: { entityKey: 'zhao', alias: '镇炉人' },
        },
      ],
    },
    styles: [
      {
        name: '反差爽快流',
        traits: ['笑点与爽点交替', '对话有活人味', '节奏极快不拖沓'],
        sample: '测灵石炸了，外门执事脸黑得像锅底，大笔一挥把陈烬发配去后山看废器坟。\n大家都觉得这小子这辈子算完了。\n只有陈烬蹲在乱铁堆里，听着耳边嗡嗡作响的吐槽声，笑得差点合不拢嘴。\n“哎哎哎，左边那个傻大个，别把老子压在痰盂底下行不行？”\n“还内门飞剑呢，铸的时候掺了三成生铁，飞快了连剑穗都烫卷边！”\n陈烬搓搓沾满铁锈的手，冲那把骂得最凶的缺牙小锤低声道：“想出来透气？行啊，先把刚才踹我那一脚的账记上。”',
      },
      {
        name: '苍凉厚重流',
        traits: ['画面宏阔', '带古史残响感', '情绪层层蓄力'],
        sample: '漫山遍野插满了断刃与裂鼎，风穿过空荡荡的铜腹，像十万个无家可归的老兵在低泣。\n青云宗的弟子只知此处埋的是废铁，却不知每一道锈斑底下，都压着一位不肯低头的大修执念。\n陈烬踩着冰冷铁屑走到山谷最深处。那尊裂成两半的青铜巨炉正微微颤鸣，炉壁上被人抹去的铭文在月光下泛起一丝极其微弱的金光。\n他伸出布满裂口的手掌贴上去，整个坟山骤然安静了一瞬。随后，一声仿佛来自三百年前的钟鸣，在他血脉深处轰然炸响。',
      },
      {
        name: '冷峻博弈流',
        traits: ['克制冷静', '步步算计', '危机贴着脸推进'],
        sample: '林栖梧将本命冰剑横在石桌上，眸光冷冽：“昨日内门大比，我的剑慢了半息。掌事说是我心境不稳。”\n陈烬低头给手里的铜炉上油，头也不抬：“剑没病，是给你铸剑的人手脏了。”\n话音未落，一缕刺骨剑气已擦着他的鬓角钉入木柱。林栖梧声音极轻：“你知道污蔑器阁是什么罪？”\n“死罪。”陈烬终于抬起眼，伸指轻轻弹了一下剑身三寸处，“可你剑脊里封的那道暗纹，每用三次就会反抽一成灵气。再过两个月大比决赛，你死在谁手里，可就不归我管了。”',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 废坟起声', goal: '唤醒第一批残器并保住守坟身份，在外门大比掀翻器阁偏见', gainLoss: '得毒舌铁锤与林栖梧同盟，被赵玄机暗中盯上', endState: '一锤震碎内门飞剑，轰动全宗' },
        { title: '第二卷 雷劫铸名', goal: '暗中修复祖师遗器，借天劫反制宗门围杀', gainLoss: '修为狂飙至铸心境，却背负全宗缉捕令', endState: '揭破炼魂井真相，率一众器灵杀出山门' },
        { title: '第三卷 万器归炉', goal: '重开青铜母炉，改写修仙界“灵根定生死”的旧铁律', gainLoss: '以折损半生寿元换取天下修士平权', endState: '万器鸣霄，旧长老会彻底坍塌' },
      ],
      plotlines: [
        { title: '废器坟秘密', kind: 'mystery', description: '逐层揭开宗门每年偷偷葬掉顶阶法宝的真正原因。', secretNotes: '全因怕开山祖师遗留剑意反噬篡位者。' },
        { title: '器脉吞劫', kind: 'growth', description: '别修士闻风丧胆的天劫，成了陈烬重铸法宝的免费淬火。', secretNotes: '' },
        { title: '剑修破障', kind: 'relationship', description: '林栖梧从怀疑到护短，与陈烬并肩拆穿师门假象。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '青铜炉底的掌印', description: '巨炉底座内侧烙着一道反常的焦黑五指印。', secretAnswer: '赵玄机当年偷袭祖师时留下的化功掌印。', importance: 3, plantInVolume: 1, resolveInVolume: 2 },
        { type: 'promise', title: '铁锤缺掉的锤牙', description: '老缺总催陈烬去内门宝库找一块灰石头。', secretAnswer: '那正是它缺失的本源核心，拼回即恢复半步仙器威能。', importance: 2, plantInVolume: 1, resolveInVolume: 3 },
      ],
    },
    units: {
      units: [
        {
          title: '听见废铁骂人',
          goal: '修好缺牙铁锤，借它的嘴打脸前来欺辱的外门恶霸',
          obstacle: '器阁执事故意克扣灵炭并诬陷陈烬偷盗法宝',
          climax: '众目睽睽下指出对方飞剑致命暗裂并一锤震散',
          outcome: '赢得林栖梧注意，正式撕开器阁黑幕第一角',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'reveal', text: '发现自己能听懂满山法宝吐槽' },
            { position: '第3章', type: 'victory', text: '外门小比一语道破对手暗裂当众反杀' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '这把飞剑是假货', beat: '陈烬被发配废器坟的第一夜，突然听见满山残器骂娘，顺手挖出毒舌铁锤“老缺”并撞破执事偷卖好铁。', isKey: true },
        { title: '师姐的剑会撒谎', beat: '林栖梧夜来扔掉一柄失灵副剑，老缺一口咬破那剑里被人动了吸灵手脚。', isKey: true },
        { title: '一锤敲碎体面', beat: '器阁弟子带人强搜坟山逼陈烬顶罪，陈烬当众用铁锤一敲，对方灵剑寸寸崩裂，惊动全峰。', isKey: true },
        { title: '炉底的焦掌印', beat: '陈烬趁夜摸近山谷深处的裂口巨炉，意外听到三百年前一段未散的怒吼。', isKey: false },
        { title: '第一道借来的雷', beat: '暗中修复筑基古镜引来异象，陈烬发现雷弧打在自己身上居然像泡温泉。', isKey: false },
        { title: '炼魂井的名单', beat: '老缺嗅出危险气息，师姐截获一张签着陈烬名字的秘密调令。', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '刚被踩进泥里的陈烬不肯认命，顺着耳边吐槽声挖出第一尊毒舌器灵，反手就捉住了执事倒卖法宝的现行',
        cliches: [{ text: '戒指里跳出白胡子老爷爷', why: '太常见了' }, { text: '反派无脑嘲讽三千字', why: '水字数' }],
        contract: {
          title: '这把飞剑是假货',
          summary: '测灵失败被发配废器坟当夜，陈烬发现自己能听见法宝心声，并顺着骂声刨出缺牙铁锤，当场看穿前来训话执事腰间飞剑是掺假残次品。',
          change: '陈烬觉醒听器本能并契约毒舌铁锤“老缺”',
          price: '被嚣张执事记恨，限三日内补齐莫须有的损耗账目',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '废器坟', characters: [{ entity: 'E1', as: '' }, { entity: 'E4', as: '' }], goal: '在破草棚熬过第一晚', conflict: '耳边吵翻天的金属骂声', turn: '挖出缺牙铁锤确认自己没疯而是开了外挂', directives: ['突出老缺嘴毒又可爱的反差'], targetChars: 1500 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '废器坟', characters: [{ entity: 'E1', as: '' }, { entity: 'E4', as: '' }], goal: '应付夜半来立威的器阁执事', conflict: '对方借口短账肆意欺压', turn: '一句点破对方腰间假飞剑裂口，震慑全场', directives: ['反击干脆利落，留住爽感'], targetChars: 1500 },
          ],
          hook: { type: 'mystery_object', text: '深夜雨停，坟山最深处那尊巨炉突然叹了口气：“三百年了，总算来个能听懂话的。”' },
          payoffs: ['reveal', 'victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '结尾只让青铜炉发出叹息，不揭露内部真相' }],
          entities: ['E1', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要提前出场赵玄机并揭露其阴谋'],
          authorNotes: '爽感与钩子齐飞，第一页就能笑出来。',
        },
      },
      {
        angle: 'cost',
        pitch: '执事扔进废器坟的“破铜镜”其实沾了魔气随时炸裂，陈烬赌命替它补上一道铜扣，险中夺得第一桶灵气',
        cliches: [{ text: '平白捡到神级功法', why: '没代价值' }],
        contract: {
          title: '十息补残镜',
          summary: '狂暴残镜在坟山躁动欲炸，陈烬为保住性命以气血为引强行替它修补缺口，成功收服第一件护身器。',
          change: '获得第一道护体器意，正式踏入辨锈境',
          price: '右手臂经脉灼伤，咳血三口',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '废器坟', characters: [{ entity: 'E1', as: '' }], goal: '阻止残镜炸毁草棚', conflict: '没有灵根无法常规压制', turn: '听懂残镜求救声，按它指示敲准致命暗裂', directives: ['写足倒计时压迫感'], targetChars: 2400 },
          ],
          hook: { type: 'countdown', text: '镜面映出山门大阵上空悄然聚起的一小片雷云' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '残镜碎片指向深处巨炉' }],
          entities: ['E1'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '高压求生开局。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '高冷剑峰师姐夜里偷偷来坟山扔废剑，却没料到陈烬听见她的冰剑正在哭诉“主人被同门下毒了”',
        cliches: [{ text: '英雄救美强行降智', why: '腻了' }],
        contract: {
          title: '冰剑在求救',
          summary: '林栖梧深夜造访废器坟处理废剑，陈烬借法宝心声察觉她本命剑已被动了手脚，两人就此产生第一次暗中交易。',
          change: '与剑峰第一天骄建立秘密交易关系',
          price: '暴露自己能听懂器灵异常的能力',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '废器坟', characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }], goal: '装傻应付冷面师姐', conflict: '冰剑尖叫着说主人马上要出事', turn: '陈烬开口说准她剑穗内藏暗毒，成功留住师姐', directives: ['突出信息差带来的极爽压制'], targetChars: 2400 },
          ],
          hook: { type: 'interrupted_action', text: '师姐还没来得及谢他，腰间传讯玉符骤然炸裂成黑灰' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '提及剑峰铸剑炉和废器坟其实同出一源' }],
          entities: ['E1', 'E3'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '用男女主聪明人试探开局。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '“无灵根，废品，拨去后山废器坟守夜。”',
          '测灵台上的灰石炸成两半时，陈烬连辩解都懒得张嘴。反正这青云宗讲究的是出身与天赋，杂役想活命，第一条规矩就是别跟拿笔的人吵架。',
          '入夜后山风像刀子，漏风草棚旁边堆满了缺口飞剑与烧焦丹炉。陈烬刚把铺盖抖开，耳边忽然“叮”地炸开一道极其欠揍的破锣嗓子。',
          '“喂喂喂！那个瘦得跟铁棍似的杂役！麻烦往左挪半步，你踩着本座的尊严了！”',
          '陈烬浑身一僵，抄起柴刀左右张望：“谁？”',
          '脚边泥堆哗啦一震，滚出半截生满绿锈、锤角缺了颗牙的黑铁小锤。“别找啦，就在你脚底下！哎哟憋死老子了，三百年来头回有个能听见我说话的活人！”',
          '陈烬深吸一口气，刚想确认自己是不是被寒气冻出了幻觉，坟山入口突然亮起一盏刺眼的灵灯。器阁执事周管事踹开柴门，冷哼一声丢下一本厚账：“新来的，上月坟山少了三柄玄铁剑，你自己签了画押赔吧。”',
          '这分明是把偷卖好铁的脏水往新丁头上泼。陈烬低下头，正不知该如何反驳，心里不禁涌起一股难以言喻的复杂情绪，手脚都有些发僵。',
          '脚边的缺牙铁锤忽然笑出了声：“小子，怕个球？瞧见他腰里别的那把亮闪闪的佩剑没有？那玩意儿刚跟我哭丧呢，说主人用三成劣铁充数，剑柄卡扣裂了半寸，待会儿他一拔剑，准得当场炸成两截！”',
          '陈烬眼神微微一亮，把笔轻轻推回周管事手边，慢条斯理道：“周管事要我认账可以，不过您腰里那把佩剑，昨晚是不是在炉火里淬歪了？”',
          '周管事脸色骤变：“放肆！你一个废灵根——”',
          '“呛啷！”陈烬脚尖一勾，顺手把周管事还没完全拔出的剑鞘轻轻一磕。清脆裂响里，一截闪着银光的剑刃当场断落，哐当砸在了青石板上。',
          '全场死寂。周管事盯着地上的断刃，面皮涨成猪肝色，连退了两步。',
          '好不容易打发走失魂落魄的周管事，雨停了。陈烬刚把铁锤揣进怀里，坟山最深处忽然传来一声浑厚低沉的叹息：“三百年了……终于来了个听得懂铁声的人。”',
        ].join('\n'),
        [
          '外门执事把那块扫地竹牌扔进泥水里时，全广场没人多看陈烬一眼。废灵根不配进内门，只配去后山守那一万件等着彻底锈烂的废铁。',
          '可踏进废器坟的第三息，陈烬的脚步突然钉死在原地——满山的破铜烂铁，居然都在同时说话。',
          '“左边那柄赤霄剑别吹了，你当年砍魔将的时候自己先崩了两颗牙！”',
          '“啧，今年新来的守坟小子看着挺机灵，就是穷了点。”',
          '陈烬顺着声音刨出一柄缺牙黑铁小锤。还没来得及细问，山道上灯火骤亮，周管事提着铁鞭气势汹汹拦在棚口，开口就要陈烬背下“失窃三柄灵剑”的黑锅。',
          '陈烬压根没急，听着铁锤在袖子里狂笑：“他自己佩剑的暗裂就在护手底下三寸，捅一下准漏风！”',
          '陈烬慢悠悠上前两步，拿铁锤柄轻轻一磕周管事腰间的炫耀佩剑。咔嚓一声脆响，上阶灵剑当众断成两截，把周管事吓得魂飞魄散。',
          '等山道重归寂静，陈烬刚松了口气，谷底深处那尊被符箓层层死锁的青铜巨炉，忽然自己响起了一声悠长的古钟余音。',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '高频套话',
          severity: 'warning',
          message: '检测到“不禁涌起一股难以言喻的复杂情绪”这类笼统心理描写，改为动作细节会让反差爽感更利落。',
          quote: '陈烬低下头，正不知该如何反驳，心里不禁涌起一股难以言喻的复杂情绪，手脚都有些发僵。',
          para: 8,
          evidence: [],
          suggestion: '用攥紧炭笔、指节发白等具体动作表现憋屈转冷静的瞬间。',
          fixOptions: [
            {
              text: '这分明是把偷卖好铁的脏水往新丁头上泼。陈烬低头盯着那行歪歪扭扭的假账，指节捏得咯咯作响，脸上却半分没显出来。',
              note: '隐忍蓄力版（推荐）',
            },
            {
              text: '这分明是把偷卖好铁的脏水往新丁头上泼。陈烬攥着炭笔，指尖蹭黑了纸角，眼皮却连抬都没抬。',
              note: '冷面干脆版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '战力与细节连贯',
          severity: 'info',
          message: '陈烬当前刚入“辨锈境”，用脚尖磕断佩剑建议补一句“正中裂缝暗伤”，避免显得像凭空大力出奇迹。',
          quote: '陈烬脚尖一勾，顺手把周管事还没完全拔出的剑鞘轻轻一磕。清脆裂响里，一截闪着银光的剑刃当场断落，哐当砸在了青石板上。',
          para: 12,
          evidence: [],
          suggestion: '点出“顺着老缺报出的三寸裂口”精准卸力，主角显得更聪明。',
          fixOptions: [
            {
              text: '“呛啷！”陈烬依着铁锤刚才的提醒，脚尖精准磕在剑鞘三寸那道暗裂上。清脆裂响里，一截闪着银光的剑刃当场崩断，哐当砸在了青石板上。',
              note: '精准巧劲版（推荐）',
            },
            {
              text: '“呛啷！”周管事一怒之下真气刚催动三分，卡扣裂口便再也撑不住，陈烬不过轻磕一下剑鞘，整截剑刃就自己飞落青石板。',
              note: '借力打力版',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '陈烬因无灵根被发配至后山废器坟', evidence_quote: '无灵根，废品，拨去后山废器坟守夜。', evidence_para: 1, risk: 'low' },
          { kind: 'knowledge', summary: '陈烬觉醒听器本能，并结识毒舌残器“缺牙铁锤”', evidence_quote: '滚出半截生满绿锈、锤角缺了颗牙的黑铁小锤。', evidence_para: 6, risk: 'medium' },
          { kind: 'event', summary: '陈烬当众磕断周管事掺假佩剑，化解背锅危机并结怨', evidence_quote: '一截闪着银光的剑刃当场断落，哐当砸在了青石板上。', evidence_para: 12, risk: 'high' },
          { kind: 'thread', summary: '埋下主线钩子：坟山深处的巨炉发出了三百年来第一声叹息', evidence_quote: '三百年了……终于来了个听得懂铁声的人。', evidence_para: 14, risk: 'high' },
        ],
        newEntities: [
          { name: '周管事', type: 'character', description: '器阁外门管事，克扣好铁并用劣质佩剑充数。' },
          { name: '青铜巨炉', type: 'item', description: '埋在废器坟最深处、会开口低语的神秘古老巨炉。' },
        ],
      },
    },
  },

  /* ──────────────────────────── 3. 诡秘悬疑 ──────────────────────────── */
  {
    id: 'suspense',
    label: '诡秘悬疑',
    tagline: '规则、反转、记忆与密室',
    hooks: [
      '守夜灯每灭一盏少一段记忆',
      '全城只有我看见头顶倒计时',
      '每天早上多出一个陌生家人',
      '替死人回完最后一条微信',
      '凶手寄来的证物里写着我的名字',
    ],
    concepts: [
      {
        title: '守夜灯',
        logline: '雾港的规矩是天黑前点齐七盏油灯——每灭一盏，全巷子就有一段记忆被永远抹掉；而昨晚，我看见自己亲手吹灭了第七盏。',
        protagonist: '周叙',
        desire: '在第七盏灯彻底熄灭前，找回自己遗忘的三天空白记忆与失踪妹妹的下落',
        coreConflict: '想查真相必须借用灯火窥见过去，可灯油是用查案人的记忆熬出来的',
        engine: '一盏残灯对应一桩反常失踪案，每次破案都在拼贴自己为何成为“共犯”的惊天真相',
        differentiators: ['规则诡秘感与硬核推理双重拉满', '主角既是调查员又是最大嫌疑人，反转极狠'],
        risks: ['线索必须严丝合缝，确保读者回头看无逻辑漏洞'],
      },
      {
        title: '第七位家人',
        logline: '我一直以为家里只有六口人。直到今天早上，餐桌上多了一双筷子，所有人都笑着管那个陌生男人叫“大哥”。',
        protagonist: '沈昭',
        desire: '在全家人都被篡改记忆前，不动声色查出这个多出来的“大哥”究竟是谁',
        coreConflict: '不能直接质问，一旦表现得不像家人就会成为下一个被“替换”的人',
        engine: '极致日常恐怖与心理谍战，每一次餐桌对话都是刀尖上的演技考核',
        differentiators: ['一句话就能起鸡皮疙瘩的都市怪谈钩子', '令人窒息的家庭密室悬疑张力爆棚'],
        risks: ['后期需顺畅打开世界观，避免局限于一栋房子'],
      },
      {
        title: '倒计城',
        logline: '一觉醒来，我发现全城每个人头顶都浮着一串红色数字——而最先归零的那个，正是刚坐进我对面的警长。',
        protagonist: '顾延',
        desire: '改写自己头顶仅剩 72 小时的倒计时，并揭穿这场精准收割的规则源头',
        coreConflict: '倒计时归零并非一定死亡，而是取决于他在所有人眼里的“可信度”',
        engine: '时间压迫感贯穿全文，用高密度博弈把每次危机逆转成借刀杀人',
        differentiators: ['开篇 30 秒就能进入生死倒计时', '规则拆解爽感媲美顶流智斗'],
        risks: ['数值计算前后必须完全一致'],
      },
    ],
    world: {
      premise: '雾港钟楼地下并非旧水闸，而是一座运行了六十年的“忘川灯塔”——每当城市出现无法承受的集体丑闻，灯塔就会熄灯抹去记忆，而周叙妹妹就是上一个拒绝闭灯的守灯人。',
      endingDirection: '周叙在全城停电夜重燃第八盏真火灯，哪怕代价是所有人都记住丑陋真相，也不再活在温柔的谎言里。',
      powerSystem: {
        name: '灯规四阶',
        levels: [
          { name: '辨焰', meaning: '能通过灯苗颜色分辨有人在撒谎还是记忆被改动。' },
          { name: '拾灰', meaning: '烧掉一张旧物件残片，回放它熄灯前三十秒的残影。' },
          { name: '借影', meaning: '短暂接管一盏熄灭灯的视线，窥见整条街的夜间异动。' },
          { name: '执夜', meaning: '可重写一处小范围记忆锚点，但会永久丢失等量的自我姓名感。' },
        ],
      },
      rules: [
        { category: '雾港夜规', text: '子时后凡灯光变绿的屋门，无论里面传出谁的哭声都不得推开', boundary: '擅自打开绿灯门', cost: '被门后记忆残影吞没替换身份', authorOnly: false },
        { category: '守灯铁律', text: '每回放一次熄灯前的残影，必须忘掉当天最想记住的一句话', boundary: '无代价回溯真相', cost: '记忆快速空洞化甚至忘掉自己是谁', authorOnly: false },
        { category: '内环密规', text: '市政档案馆第零号卷宗严禁在白天翻阅，唯一钥匙在许队长袖扣内', boundary: '试图强拆零号档案柜', cost: '触发全城灯塔警报并遭清道夫灭口', authorOnly: true },
      ],
      entities: [
        {
          key: 'zhou',
          type: 'character',
          name: '周叙',
          tier: 'core',
          aliases: ['周顾问'],
          secretAliases: [],
          profile: {
            role: '主角 / 失忆守灯人',
            desire: '找回丢失的三天空白记忆与妹妹的下落',
            fear: '查到最后发现自己才是亲手毁掉那盏灯的元凶',
            flaw: '过度理性，习惯把自己的疼痛也当成证物记录',
            speech: {
              habits: ['随时念时间与细节数字', '常用极平静的语气说吓人的推论'],
              avoids: ['不愿面对妹妹离开前的最后一条录音'],
              liesBy: '刻意漏掉一条关键时间差',
              samples: [
                '灯油只剩两寸，撒谎的人先开口。',
                '你说你昨晚一直在睡觉——那鞋底的红泥是哪来的？',
                '我不怕忘掉她，我怕哪天有人替我编一个假的她。',
              ],
            },
          },
          description: '旧钟表铺老板兼刑侦特聘顾问，随身揣着一本记满时间的黑皮手账。',
          secretNotes: '他手账里被人撕掉的三页，正是他亲手吹灭第七盏灯的经过。',
        },
        {
          key: 'xu',
          type: 'character',
          name: '许明城',
          tier: 'core',
          aliases: ['许队长'],
          secretAliases: ['零号守灯人'],
          profile: {
            role: '治安署队长 / 暗面监管者',
            desire: '维持雾港绝对稳定，不惜定期抹平丑闻记忆',
            fear: '六十年前灯塔失控的灾难重演',
            flaw: '自以为背负一切罪孽是为了救大多数人',
            speech: {
              habits: ['说话温和周全，喜欢递热咖啡'],
              avoids: ['从不正面回答“灯塔底下是什么”'],
              liesBy: '说百分之九十的真话，只藏最致命的百分之一',
              samples: [
                '周叙，有些记忆放进档案袋封存，比留在街上害人强。',
                '喝口热的吧，雾这么大，别着凉了。',
                '你妹妹不是失踪，她是选择了最安静的岗位。',
              ],
            },
          },
          description: '雾港治安署重案队长，总是衣冠整齐、眼神疲惫而克制。',
          secretNotes: '其实正是掌控全城记忆删除权限的零号守灯人。',
        },
        {
          key: 'tang',
          type: 'character',
          name: '唐鸢',
          tier: 'core',
          aliases: ['唐法医'],
          secretAliases: [],
          profile: {
            role: '法医 / 唯一信得过的同伴',
            desire: '查清停尸房为何总在熄灯后少一具无名尸',
            fear: '哪天自己的记忆也被改成“一切正常”',
            flaw: '嘴上嫌周叙疯狂，行动上永远陪他走到最黑的屋子',
            speech: {
              habits: ['语气干脆略带冷幽默', '爱用解剖细节吐槽诡异现象'],
              avoids: ['不愿承认自己也害怕黑灯'],
              liesBy: '故意把吓人的事说成医学常理',
              samples: [
                '尸体不会说谎，但替尸体签字的活人会。',
                '下次进绿灯屋之前，麻烦先告诉我你的银行卡密码。',
                '手账别撕了，万一你忘了自己是谁，我负责帮你认。',
              ],
            },
          },
          description: '眼神清醒锐利的年轻法医，白大褂口袋里总插着一支红油笔。',
          secretNotes: '',
        },
        {
          key: 'lamp',
          type: 'item',
          name: '七号青铜油灯',
          tier: 'important',
          aliases: ['七号灯'],
          secretAliases: [],
          profile: null,
          description: '缺了半只灯耳的旧铜灯，火焰正常为暖黄，遇谎言转幽绿。',
          secretNotes: '灯底内侧刻着周叙自己的指纹印。',
        },
      ],
      initialStates: [
        { entityKey: 'zhou', attribute: 'realm', slot: '', value: '辨焰', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'lamp', attribute: 'holder', slot: '', value: '周叙', valueNum: null, objectKey: 'zhou', authorOnly: false },
        { entityKey: 'xu', attribute: 'location', slot: '', value: '雾港治安署', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'zhou', toKey: 'tang', attribute: 'trust', value: '生死搭档，互相核对记忆真伪', score: 3, authorOnly: false },
        { fromKey: 'xu', toKey: 'zhou', attribute: 'hostility', value: '表面关照实则严密监控其记忆恢复', score: 2, authorOnly: true },
      ],
      secrets: [
        {
          text: '许明城正是暗中掌控全城熄灯删记忆权限的零号守灯人',
          truth: 'true',
          topicKeys: ['xu'],
          knownByKeys: ['xu'],
          revealsAlias: { entityKey: 'xu', alias: '零号守灯人' },
        },
      ],
    },
    styles: [
      {
        name: '冷冽密室流',
        traits: ['细节精准如钟表', '环境寒意渗骨', '每段结尾留一个逻辑破绽'],
        sample: '凌晨两点十七分，周叙准时醒来。屋里没有一点风，桌上的七号青铜油灯却矮了半寸。\n他摸出枕边那本黑皮手账。昨晚临睡前他在末页写过一行字：七盏全亮，无异。\n可此刻纸页底下多了半行陌生的笔迹，墨迹还没干透，写得又急又歪——\n“别信镜子里的自己。昨晚熄灯的，是你。”\n周叙僵在床沿。窗外浓雾里，隔壁街角那盏路灯缓缓转成了刺眼的幽绿色。',
      },
      {
        name: '黑色幽默悬疑流',
        traits: ['对话带冷笑点', '紧绷里透着活人气', '节奏明快'],
        sample: '唐鸢戴好白手套，对着停尸柜里那张空荡荡的铁床叹了口气。\n“好消息是，昨晚死的那位兄弟现在不用交停尸费了。”她转头看向周叙，“坏消息是，值班表上写的签名是我自己的，但我发誓我昨晚连袜子都没脱。”\n周叙没笑，用指尖轻轻蹭了一下柜门把手，上面沾着一点温热的灯油。\n“别查值班表了。”他把七号灯举到两人中间，“灯苗变绿了，说明拿走尸体的人，现在就站在这层楼里。”',
      },
      {
        name: '心理谍战流',
        traits: ['信息差紧绷', '笑里藏刀', '一句对话两次反转'],
        sample: '许明城替周叙满上一杯热咖啡，微笑道：“昨晚雨大，你店门口的七号灯是不是又灭了一盏？”\n周叙盯着杯面轻轻晃动的倒影，没有接话，也没有喝。\n灯塔的规矩全城皆知：一旦某盏灯真的灭过，没人会记得它“灭过”。\n许队长刚才那句话，恰恰证明了他根本没受到遗忘影响。',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 熄灭的第七盏', goal: '顺着自己笔迹留下的警告，追查三天空白记忆与失踪妹妹线索', gainLoss: '得法医唐鸢生死信任，却发现全城都在帮他“掩盖”自己做过的事', endState: '撬开钟楼暗门，看见七盏灯真实倒影' },
        { title: '第二卷 绿灯夜巷', goal: '连破三桩绿灯门失踪案，揪出隐藏在治安署的零号守灯人', gainLoss: '找回大部分记忆碎片，却被迫与昔日盟友彻底决裂', endState: '许明城当面摊牌，城市面临记忆彻底清零倒计时' },
        { title: '第三卷 第八盏真火', goal: '在全城熄灯夜重燃真火，让所有人找回被偷走的真实过去', gainLoss: '周叙失去最平静的日常，换来整座雾港清醒的黎明', endState: '雾散钟鸣，真火长明' },
      ],
      plotlines: [
        { title: '丢失的三天', kind: 'mystery', description: '周叙层层还原自己为何在失忆前留下“别信自己”的警告。', secretNotes: '他故意吹灯制造假死盲区，只为把妹妹的求救证据藏进灯灰。' },
        { title: '记忆锚点战', kind: 'conflict', description: '与零号守灯人展开智斗，守住不被篡改的真实记忆。', secretNotes: '' },
        { title: '生死搭档', kind: 'relationship', description: '唐鸢与周叙互相充当对方的“记忆备份人”。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '手账被撕掉的三页', description: '黑皮手账第 41 到 43 页残留着不整齐的锯齿撕口。', secretAnswer: '记录了周叙亲手吹灭第七盏灯前与妹妹的最后一通加密对话。', importance: 3, plantInVolume: 1, resolveInVolume: 2 },
        { type: 'promise', title: '变绿的门缝灯', description: '巷尾 14 号铁门每到子时就会渗出绿光。', secretAnswer: '通往忘川灯塔地下的第一处旧检修口。', importance: 2, plantInVolume: 1, resolveInVolume: 2 },
      ],
    },
    units: {
      units: [
        {
          title: '墨迹未干的警告',
          goal: '查清手账上“昨晚熄灯的是你”究竟是谁写下的',
          obstacle: '街坊记忆全被同步改写，治安署暗中收缴旧灯',
          climax: '子时独自守在绿灯门前，用七号灯回放三十秒真相残影',
          outcome: '确认字迹确实出自自己，并摸到妹妹留下的第一件信物',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'reveal', text: '手账多出墨迹未干的自己笔迹警告' },
            { position: '第3章', type: 'reveal', text: '首次拾灰回放残影，听见妹妹最后一句加密提示' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '别信镜子里的自己', beat: '周叙午夜惊醒，发现手账多出墨迹未干的警告——竟然是自己的笔迹，门外路灯恰好转绿。', isKey: true },
        { title: '停尸房里的空床', beat: '法医唐鸢发现昨夜多出一具无名失踪记录，两人比对时间差惊觉整条街集体少了一晚记忆。', isKey: true },
        { title: '三十秒残影', beat: '周叙冒险烧掉袖口残片回放熄灯前三十秒，在雾里看见妹妹把钥匙塞进了他的衣领。', isKey: true },
        { title: '咖啡里的试探', beat: '许队长清晨来访递上热咖啡，一句无心之言暴露了他根本没有忘掉昨晚的事。', isKey: false },
        { title: '绿灯门十四号', beat: '两人子时逼近巷尾绿灯铁门，听见门后传来敲打钟表零件的熟悉节奏。', isKey: false },
        { title: '第二份口供', beat: '周叙在旧怀表夹层里摸出自己预先录好的语音：记住，千万别把表交给许明城。', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '一觉醒来手账上多出自己笔迹写下的“昨晚熄灯的是你”，周叙反手封死门窗展开自我审讯',
        cliches: [{ text: '反派突然跳出来解释规则', why: '破坏诡秘压迫感' }, { text: '主角大惊失色尖叫不止', why: '太蠢太吵' }],
        contract: {
          title: '别信镜子里的自己',
          summary: '午夜两点十七分周叙惊醒，发现黑皮手账多出一行墨迹未干的警告——笔迹与自己分毫不差。门外雾中路灯瞬间变绿，门铃却在这时响起。',
          change: '周叙意识到自己缺失三天记忆并开始怀疑自身',
          price: '左手虎口莫名多出一道刚烫过的灯油水泡',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '旧钟表铺', characters: [{ entity: 'E1', as: '' }], goal: '核实昨晚是否真有人潜入店中', conflict: '所有锁扣完好且墨迹是自己的右手笔迹', turn: '灯苗骤然转绿，证实警告并非恶作剧', directives: ['用精准时间与物理细节把鸡皮疙瘩拉满'], targetChars: 1600 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '旧钟表铺', characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }], goal: '应对深夜急促敲门的访客', conflict: '绿灯已亮，绝不能乱开门', turn: '门外竟是唐鸢带着一份写着周叙名字的失踪报告', directives: ['结尾双悬念直接炸开'], targetChars: 1400 },
          ],
          hook: { type: 'reveal', text: '报告照片上，失踪者的右手虎口，贴着一块和周叙一模一样的旧纱布' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '手账 41-43 页锯齿撕口第一次进入镜头' }],
          entities: ['E1', 'E3', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['绝对不要提前点破许明城是零号守灯人'],
          authorNotes: '开篇悬疑密度拉满，一口气逼读者翻到第 2 章。',
        },
      },
      {
        angle: 'cost',
        pitch: '周叙冒着违背夜规的致命风险强行打开半寸绿灯门，换回了一张来自三天前自己的带血纸条',
        cliches: [{ text: '纯吓唬无实质线索', why: '空洞' }],
        contract: {
          title: '门缝里的三天前',
          summary: '绿灯照进走廊，周叙明知触规必遭反噬，仍用七号灯挡住门缝拽出一张纸条，代价是当场忘掉了母亲的脸。',
          change: '拿到关键线索并亲身验证灯规代价',
          price: '忘记了一段极为珍贵的早年记忆',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '旧钟表铺门外', characters: [{ entity: 'E1', as: '' }], goal: '抢回落在绿光里的半截纸条', conflict: '绿影逼近门缝随时吞人', turn: '硬抢成功但头脑一阵剧痛空白', directives: ['强化失忆瞬间的冰冷恐惧'], targetChars: 2400 },
          ],
          hook: { type: 'mystery_object', text: '纸条背面只写着四个字：去查停尸房。' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '纸条锯齿恰好与手账缺口吻合' }],
          entities: ['E1', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '规则 horror 爽感拉满。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '清晨许队长微笑登门送热咖啡，周叙靠一句话的反常逻辑，当场听出全城只有队长没被抹掉记忆',
        cliches: [{ text: '坏人直接暴露邪恶笑容', why: '低级' }],
        contract: {
          title: '多出来的那句话',
          summary: '许明城前来例行安慰，却随口问起“昨晚那盏灯是不是又灭了”，周叙瞬间锁定对方拥有不被灯塔影响的特权。',
          change: '周叙暗中将许队长列入最高危险观察对象',
          price: '不得不当面演戏，暴露了自己起疑的风险',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '旧钟表铺', characters: [{ entity: 'E1', as: '' }, { entity: 'E2', as: '' }], goal: '不动声色套出队长昨晚行踪', conflict: '对手老练圆滑无懈可击', turn: '用“无人会记得灯灭”规则反推出致命破绽', directives: ['全程微笑对话，暗流涌动'], targetChars: 2400 },
          ],
          hook: { type: 'interrupted_action', text: '许队长起身离开时，袖扣闪过一抹与七号灯如出一辙的暗青铜光' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '隐约提到档案馆有份零号旧卷' }],
          entities: ['E1', 'E2', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要直接写明许明城就是零号守灯人'],
          authorNotes: '高智商心理博弈开场。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '凌晨两点十七分，周叙准时睁开眼，听见墙上的挂钟正好“咔哒”走完最后一格。',
          '屋里没开窗，可桌角那盏七号青铜油灯却比睡前矮了足足半寸。一股淡淡的焦蜡味浮在冷空气里，像是刚刚才被人吹灭又重新点燃。',
          '周叙光脚下床，从抽屉最里层摸出那本黑皮手账。第 40 页上留着他睡前的记录——“七盏全亮，无异。”字迹工整平稳，一如既往。',
          '他往后翻了一页。第 41 到 43 页被人齐根撕掉了，锯齿毛边还发着潮。就在紧跟着的第 44 页顶格，赫然多出了一行还没彻底干透的钢笔字，笔画发抖，却清清楚楚是他自己的笔迹：',
          '“别信镜子里的自己。昨晚亲手吹灭第七盏灯的人，是你。”',
          '周叙死死盯着那行墨字，心跳一下快过一下，一股毛骨悚然的恐惧不由自主地瞬间席卷了他的全身。',
          '他抬起左手，虎口位置毫无征兆地传出一阵灼痛。灯光下，那里多出了一块刚起不久的透明水泡，边缘沾着一抹极其细小的青铜灯灰。',
          '窗外浓雾翻涌。巷口那盏一直泛着暖黄的路灯，在这一刻“嗤”地闪了两下，骤然转成了刺眼的幽绿色。雾港的夜规全城三岁小孩都背得出：灯色转绿，无论门外是谁，绝不可开。',
          '“笃、笃、笃。”三声急促而克制的叩门声，恰在此时砸在了旧钟表铺的玻璃门上。',
          '门外响起唐鸢压得极低的声音，带着奔跑后的微喘：“周叙，别开灯，快开缝——我是活人。刚才停尸房少了一具无名尸，我手里拿到了你的签名。”',
          '周叙抓起桌上的七号青铜油灯，灯苗此刻竟稳稳地发着暖黄——门外的她没说谎。他迅速拉开门锁半寸，唐鸢闪身挤进来，反手把一张折皱的失踪核查单拍在了玻璃柜台上。',
          '单子最下方印着一张黑白照片。那名失踪者的右手虎口位置，贴着一块和周叙记忆里一模一样的旧纱布。',
        ].join('\n'),
        [
          '全雾港的人都习惯了在天黑前数清七盏灯，因为只有老一辈才知道，每少亮一盏，整条街就会有人被悄悄剪掉一段记忆。',
          '周叙在凌晨两点十七分惊醒时，屋里的七号油灯苗子正在发绿。',
          '他没有尖叫，只是稳稳坐起身，翻开枕边黑皮手账。原本整整齐齐的页码中间硬生生少掉了三页，紧接着的白纸上，墨迹尚未干透，写着一行发抖却无比熟悉的字：“别信自己，熄灯的就是你。”',
          '指尖抹过墨迹，确实沾了一点蓝黑钢笔水——那是他店里唯一在用的墨水。更诡异的是，他的右手虎口不知何时多出一道新鲜的烫伤水泡。',
          '楼下玻璃门忽然传来急促敲击。唐鸢顶着一身寒雾钻进铺子，声音紧绷：“昨晚整栋治安署都像睡过头了，只有我袖子里夹着这张纸条。周叙，你妹妹的档案，今早变成空白了。”',
          '周叙低头看着窗外浓绿色的雾气，缓缓合上手账：“不止她的档案。我好像，也把昨晚自己干了什么给忘了。”',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '形容堆砌',
          severity: 'warning',
          message: '“毛骨悚然的恐惧不由自主地瞬间席卷了他的全身”堆叠了太多抽象惊悚词，悬疑更怕“安静的反常动作”。',
          quote: '周叙死死盯着那行墨字，心跳一下快过一下，一股毛骨悚然的恐惧不由自主地瞬间席卷了他的全身。',
          para: 6,
          evidence: [],
          suggestion: '删去抽象词，改写他用指腹蹭掉墨迹、确认真实性的冷静失控感。',
          fixOptions: [
            {
              text: '周叙盯着那行墨字看了足足五秒，缓缓伸出食指按上去。指腹沾上一抹尚未干透的蓝黑墨水——这是他铺子里唯一在用的旧墨。',
              note: '冷冽实感版（推荐）',
            },
            {
              text: '周叙没退，指尖却控制不住地轻轻一抖。他盯着纸页上那个收锋极撇的“你”字——连右手小指习惯性的顿笔都分毫不差。',
              note: '细节惊悚版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '手部左右连贯',
          severity: 'info',
          message: '第 7 段写水泡在“左手虎口”，第 12 段若未指明“右手”，建议保持照片与本人伤处左右完全一致以防读者出戏。',
          quote: '那名失踪者的右手虎口位置，贴着一块和周叙记忆里一模一样的旧纱布。',
          para: 12,
          evidence: [],
          suggestion: '将左右手统一为“左手虎口”，或明示镜像反转的细思极恐伏笔。',
          fixOptions: [
            {
              text: '单子最下方印着一张黑白照片。那名失踪者的左手虎口位置，赫然贴着一块和周叙水泡位置分毫不差的旧纱布。',
              note: '严丝合缝版（推荐）',
            },
            {
              text: '单子最下方印着一张黑白照片。那名失踪者的右手虎口贴着旧纱布——恰似站在镜子里与周叙相对的那个自己。',
              note: '镜像反转伏笔版',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '凌晨 2:17 周叙发现手账第 41-43 页被撕，多出自己笔迹写下的警告', evidence_quote: '别信镜子里的自己。昨晚亲手吹灭第七盏灯的人，是你。', evidence_para: 5, risk: 'high' },
          { kind: 'state', summary: '周叙左手虎口莫名多出一块带青铜灯灰的新鲜水泡', evidence_quote: '那里多出了一块刚起不久的透明水泡，边缘沾着一抹极其细小的青铜灯灰。', evidence_para: 7, risk: 'medium' },
          { kind: 'event', summary: '巷口路灯变绿，唐鸢携失踪核查单深夜造访旧钟表铺', evidence_quote: '唐鸢闪身挤进来，反手把一张折皱的失踪核查单拍在了玻璃柜台上。', evidence_para: 11, risk: 'low' },
          { kind: 'thread', summary: '伏笔：核查单照片上的失踪者虎口位置与周叙伤处高度重合', evidence_quote: '那名失踪者的右手虎口位置，贴着一块和周叙记忆里一模一样的旧纱布。', evidence_para: 12, risk: 'high' },
        ],
        newEntities: [
          { name: '失踪核查单', type: 'item', description: '唐鸢深夜带来的档案纸，上面印着虎口贴纱布的神秘失踪者照片。' },
        ],
      },
    },
  },

  /* ──────────────────────────── 4. 都市异能 ──────────────────────────── */
  {
    id: 'urban',
    label: '都市异能',
    tagline: '烟火、反差、脑洞与打脸',
    hooks: [
      '二手旧货铺专收执念物件',
      '我能看见别人头顶的真实价格',
      '辞职当天觉醒了时间回档三秒',
      '夜班出租车拉的全是熟面孔',
      '把系统任务反手卖给富二代',
    ],
    concepts: [
      {
        title: '三秒回档',
        logline: '被老板当众羞辱辞职的那天，我觉醒了只能回档三秒的能力——别人以为三秒很短，可赌桌、打斗和套话里，三秒够赢一辈子。',
        protagonist: '陆遥',
        desire: '用这看似鸡肋的三秒回档，在弱肉强食的地下奇物圈一路逆袭，把欠家里的老房子赎回来',
        coreConflict: '每次连续回档超过三次就会耳鸣流鼻血，而且对手的直觉也会被微弱留痕',
        engine: '小场面微操爽感爆棚，从街边打假赌石一路杀进隐藏在城市霓虹底下的异能财阀',
        differentiators: ['低门槛高上限的聪明异能，看主角秀操作极上头', '都市烟火气浓，节奏轻快爽利'],
        risks: ['务必严格守住“三秒限制”，别越写越崩'],
      },
      {
        title: '万物明码',
        logline: '一觉醒来，我看见所有人头顶都标着真实底价——直到我撞见那个扫地大爷，他头顶的标价后面跟了十一个零。',
        protagonist: '江澈',
        desire: '靠捡漏被严重低估的人和旧物，建立起全市谁都不敢忽视的新秩序',
        coreConflict: '标价越高背后牵涉的因果越危险，看穿底牌本身就会招来暗杀',
        engine: '信息差鉴宝与挑人爽点密集，每章都有“全世界看走眼只有我懂”的痛快',
        differentiators: ['开篇钩子一秒抓人，商业爽感极强', '反套路人物群像鲜活立体'],
        risks: ['标价体系要有清晰参考尺度，别通胀失控'],
      },
      {
        title: '旧物执念铺',
        logline: '老街转角有家只在凌晨两点开的二手铺——我不收金银，专收人们最舍不得扔掉的旧物件，顺带帮活人把没说完的账了结。',
        protagonist: '夏言',
        desire: '凑齐九件带“红绳标签”的特殊旧物，唤醒昏迷了五年的姐姐',
        coreConflict: '每收一件执念旧物就必须替旧主完成一个心愿，超时未完执念就会反噬店主',
        engine: '一件旧物一个都市奇谈反转，温情、冷幽默与暗黑异能巧妙融合',
        differentiators: ['极具画面感的深夜治愈暗黑氛围', '单元剧结构最适合长线连载'],
        risks: ['每件旧物收尾要有爽点与余味兼备'],
      },
    ],
    world: {
      premise: '繁华江城的霓虹灯底下藏着一座只对异能者开放的“夜行拍卖场”，陆遥的祖父当年正是为了销毁一枚能倒流三十分钟的母表而遭财阀围杀，三秒回档只是母表裂出的第一片碎芯。',
      endingDirection: '陆遥联手街边怪咖与正直女刑警拆穿黑市垄断，当众砸碎控制时间的母表残芯，还普通人干干净净的明天。',
      powerSystem: {
        name: '微操四阶',
        levels: [
          { name: '瞬感', meaning: '能预判或回档 3 秒内的动作与对话，每天限用十次。' },
          { name: '留痕', meaning: '回档时可保留手里一件小物的位置或温度，制造神级魔术。' },
          { name: '错频', meaning: '将自身三秒错开对方视线，实现极短距闪身躲弹。' },
          { name: '定刻', meaning: '强制拉停周围五米内三秒钟，用一次折损一月精力。' },
        ],
      },
      rules: [
        { category: '时间铁律', text: '每次回档绝对不能超过 3 秒，且不可连续回档超过 3 次', boundary: '无冷却无限读档', cost: '剧烈耳鸣、鼻血不止甚至短暂失明', authorOnly: false },
        { category: '夜行规矩', text: '异能者在普通人镜头前暴露超凡力量超过十秒，必被执序局封存能力', boundary: '大庭广众开挂斗殴', cost: '抹去行踪并处以高额违约罚款', authorOnly: false },
        { category: '财阀暗规', text: '天衡集团地下三层压着母表残芯，任何觉醒时间系能力的新人都会被列为猎物', boundary: '陆遥过早暴露回档特征', cost: '招来专业猎手全城追杀', authorOnly: true },
      ],
      entities: [
        {
          key: 'lu',
          type: 'character',
          name: '陆遥',
          tier: 'core',
          aliases: ['小陆'],
          secretAliases: [],
          profile: {
            role: '主角 / 刚辞职的打工人',
            desire: '堂堂正正赚够钱赎回老房子，顺便查清祖父车祸真相',
            fear: '三秒钟还是救不了真正想救的人',
            flaw: '嘴碎爱吐槽，见不得老实人被当韭菜割',
            speech: {
              habits: ['爱讲现代冷幽默', '遇事习惯心里倒数三二一'],
              avoids: ['不愿提起辞职前被冤枉那晚的细节'],
              liesBy: '故作慌张诱敌先出手',
              samples: [
                '三秒钟确实不够谈恋爱，但够你把刚才那句脏话咽回去。',
                '别急着笑，这枚表刚才已经告诉我你底牌是什么了。',
                '老板，辞职信我放桌上了，顺便提醒你，三秒后茶杯要洒。',
              ],
            },
          },
          description: '穿着洗白卫衣的二十四岁前设计师，反应快得像只夜间黑猫。',
          secretNotes: '他腕上祖父留下的停摆机械表里，嵌着母表第一片碎芯。',
        },
        {
          key: 'he',
          type: 'character',
          name: '贺沉舟',
          tier: 'core',
          aliases: ['贺总'],
          secretAliases: ['零号买家'],
          profile: {
            role: '天衡投资董事长 / 幕后猎手',
            desire: '集齐三片母表碎芯，重启十年前那场改变家族命运的交易',
            fear: '再一次失去时间掌控权',
            flaw: '骨子里傲慢，总把万物都算成ROI和筹码',
            speech: {
              habits: ['言简意赅，喜用商业词形容生死'],
              avoids: ['不愿提起陆遥祖父的名字'],
              liesBy: '用“双赢合作”掩盖单方面灭口',
              samples: [
                '年轻人的天赋很值钱，可惜放在自己手里容易贬值。',
                '给你两个选择：卖给我，或者我免费接手。',
                '时间是江城唯一买不到的期货。',
              ],
            },
          },
          description: '江城最年轻的顶流投资人，常戴一副无框金丝眼镜。',
          secretNotes: '地下夜行拍卖场的神秘幕后金主“零号买家”。',
        },
        {
          key: 'cheng',
          type: 'character',
          name: '程夏',
          tier: 'core',
          aliases: ['程警官'],
          secretAliases: [],
          profile: {
            role: '执序局特别调查员 / 欢喜冤家搭档',
            desire: '把江城那些披着西装的地下异能犯罪团伙连根拔起',
            fear: '体制内有人早已和夜行拍卖场穿一条裤子',
            flaw: '行动派直球选手，经常被陆遥的三秒套路气笑',
            speech: {
              habits: ['说话利落像连珠炮'],
              avoids: ['死不承认自己也爱喝路边奶茶'],
              liesBy: '板着脸说是例行公事',
              samples: [
                '陆遥，你老实交代，刚刚那杯冰美式是怎么自己躲开我手的？',
                '别耍小聪明，这次跟我走，保护你顺便抓条大鱼。',
                '三秒后你要是敢溜，我就顺手给你加张妨碍公务单。',
              ],
            },
          },
          description: '高马尾利落短外套的女调查员，查案眼神比监控还尖。',
          secretNotes: '',
        },
        {
          key: 'watch',
          type: 'item',
          name: '停摆旧怀表',
          tier: 'important',
          aliases: ['旧表'],
          secretAliases: [],
          profile: null,
          description: '祖父留下的银壳旧怀表，指针永远停在 23:57。',
          secretNotes: '表芯深处封印着能触发三秒回档的第一片母表残芯。',
        },
      ],
      initialStates: [
        { entityKey: 'lu', attribute: 'realm', slot: '', value: '瞬感', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'watch', attribute: 'holder', slot: '', value: '陆遥', valueNum: null, objectKey: 'lu', authorOnly: false },
        { entityKey: 'he', attribute: 'location', slot: '', value: '天衡大厦顶层', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'lu', toKey: 'cheng', attribute: 'trust', value: '互怼试探但关键时刻极度靠谱', score: 2, authorOnly: false },
        { fromKey: 'he', toKey: 'lu', attribute: 'hostility', value: '暗中追踪这块突然觉醒的碎芯', score: 2, authorOnly: true },
      ],
      secrets: [
        {
          text: '贺沉舟就是地下夜行拍卖场收购时间碎芯的幕后零号买家',
          truth: 'true',
          topicKeys: ['he'],
          knownByKeys: ['he'],
          revealsAlias: { entityKey: 'he', alias: '零号买家' },
        },
      ],
    },
    styles: [
      {
        name: '机灵爽快流',
        traits: ['口语鲜活接地气', '节奏脆爽有笑点', '微操反杀像打电竞'],
        sample: '经理把辞职信甩在桌上，顺手抄起滚烫的茶杯要往陆遥脸上泼：“干不了滚蛋，连赔款都别想拿！”\n茶水扑面的那一瞬间，世界忽然像被人按下了倒放键。\n三、二、一。\n热茶退回杯口，经理狰狞的表情重新缩回嘴角。陆遥不慌不忙地往左让了半步，顺手把那份藏着对方贪污发票的文件夹往桌边一推。\n“哗啦！”热茶稳稳浇进了经理自己的西装裤裆，顺便湿透了满桌脏账。\n陆遥笑眯眯拿起背包：“老板，刚才提醒你了，端稳点嘛。”',
      },
      {
        name: '霓虹电影流',
        traits: ['光影画面极强', '都市孤寂与张力并存', '干净有质感'],
        sample: '凌晨十二点的江城下了场细雨，高架桥霓虹把柏油路映得像碎掉的翡翠。\n陆遥靠在便利店门口啃完最后一口关东煮，腕上那块停摆十年的银壳旧表，突然极轻地“咔哒”跳了一格。\n街对面便利店橱窗外，一辆失控冲来的黑色轿车离他只有两米——下一秒，雨滴悬停半空，时光猛地倒退三秒。\n陆遥退后一步，看着轿车擦着衣角轰鸣撞上空无一人的广告牌。他抹了把嘴角的汤渍，第一次意识到，自己手里攥着的恐怕不是什么便宜货。',
      },
      {
        name: '暗流博弈流',
        traits: ['高智商套话', '都市职场与暗黑拍卖无缝切换'],
        sample: '贺沉舟把一张支票推过红木长桌，眼神平和得像在谈天气：“一百万，买你手里那块不走的破表。”\n陆遥在心里默数了三秒——他故意抓起支票装作心动：“行啊，两百万，我怕你舍不得。”\n贺沉舟瞳孔微微一缩，手指下意识摸了一下西装内袋：“成交。”\n咔嚓。三秒回档。\n这一次陆遥笑着没碰支票，反而稳稳往后一靠：“贺总连价都不还，看来这块表的来路，比我想的贵得多。”',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 三秒翻盘', goal: '靠辞职当天觉醒的微操异能赢下第一笔救命钱，撞开夜行拍卖场大门', gainLoss: '得执序局女调查员程夏关注，却被零号买家暗中标记', endState: '在一场地下赌石局里以三秒回档爆冷横扫千万' },
        { title: '第二卷 夜行江城', goal: '追查祖父车祸真相，连拆三处异能黑市暗庄', gainLoss: '能力进阶至“留痕”境，与贺沉舟正面摊牌', endState: '夺回第二片母表碎芯，陷入天衡集团全城封锁' },
        { title: '第三卷 归零重开', goal: '在零点钟声敲响前摧毁母表操控网', gainLoss: '放弃逆天改命的私心，守护整座江城正常运转的明天', endState: '怀表重走，霓虹依旧温柔' },
      ],
      plotlines: [
        { title: '祖父与母表', kind: 'mystery', description: '从停摆旧怀表入手，揭开十年前财阀围杀真相。', secretNotes: '贺沉舟父亲正是当年主谋之一。' },
        { title: '微操进化路', kind: 'growth', description: '把鸡肋的三秒钟玩出千变万化的破局花样。', secretNotes: '' },
        { title: '猫鼠同盟', kind: 'relationship', description: '陆遥与程夏从互相怀疑变成最佳拍档。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '停在 23:57 的指针', description: '旧表指针十几年没动过，但每次遇险会微微颤动。', secretAnswer: '那是十年前祖父销毁母表事故发生的精确时刻。', importance: 3, plantInVolume: 1, resolveInVolume: 2 },
        { type: 'promise', title: '匿名转来的三百万', description: '陆遥辞职次日收到一笔备注“旧表定金”的神秘汇款。', secretAnswer: '贺沉舟的手下试探陆遥是否真正觉醒碎芯。', importance: 2, plantInVolume: 1, resolveInVolume: 2 },
      ],
    },
    units: {
      units: [
        {
          title: '辞职与倒放键',
          goal: '先让前老板当众社死，再用三秒回档救下濒临破产的老宅危机',
          obstacle: '无钱交尾款、黑市中间人联手做局坑杀新人',
          climax: '在旧货夜市连用两次三秒回档绝地反杀',
          outcome: '赚到第一桶金，同时被程夏与贺沉舟同时盯上',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'victory', text: '三秒回档反泼滚茶，顺带亮出经理贪污暗账' },
            { position: '第3章', type: 'victory', text: '旧货市场用三秒试错连捡两大漏' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '三秒后茶杯要洒', beat: '辞职谈判被前老板泼滚茶，旧怀表骤然倒退三秒，陆遥侧身避开反让热茶泼进对方脏账。', isKey: true },
        { title: '停摆指针跳了一格', beat: '回家路上用三秒避开失控车辆，发现路边买奶茶的女调查员程夏竟然看穿了他的残影异常。', isKey: true },
        { title: '夜市里的三次读档', beat: '急需筹钱赎房，陆遥带祖父旧物闯旧货黑市，靠两次回档反诈黑心摊主大赚五十万。', isKey: true },
        { title: '鼻血与铁律', beat: '贪心想连用第四次回档时剧烈耳鸣出血，陆遥亲手记下“绝不连超三次”的保命红线。', isKey: false },
        { title: '不还价的买家', beat: '西装革履的贺沉舟派人开价一百万收购旧表，陆遥套话试出对方急不可耐的底牌。', isKey: false },
        { title: '夜行拍卖场请柬', beat: '程夏深夜堵门丢来一张黑色烫金请柬：“想查你爷爷那块表？明晚带你去抓大鱼。”', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '刚被冤枉辞退的陆遥反手触发三秒回档，不仅当场反泼滚茶出气，还抓住了经理藏在抽屉里的致命把柄',
        cliches: [{ text: '打完脸还要念一长段装逼台词', why: '尴尬' }],
        contract: {
          title: '三秒后茶杯要洒',
          summary: '部门经理栽赃陆遥背锅并泼茶羞辱，祖父旧表骤然触发三秒回档，陆遥精准避开并反手揭露对方的假账，潇洒走人。',
          change: '陆遥觉醒“三秒回档”能力并发现自己拿回主动权',
          price: '回档后一阵轻微耳鸣，并彻底得罪背景复杂的经理',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '写字楼办公室', characters: [{ entity: 'E1', as: '' }], goal: '拿到应得的工资体面辞职', conflict: '经理仗势欺人并泼滚茶', turn: '时间倒退三秒，反让茶水毁了经理西装与假账', directives: ['快准狠，都市打工人看得通体舒畅'], targetChars: 1600 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '地铁口便利店', characters: [{ entity: 'E1', as: '' }], goal: '消化刚觉醒的怪事', conflict: '街头突发小事故验证能力边界', turn: '怀表指针跳回 23:57，收到陌生短信询价旧表', directives: ['立刻引出主线大局'], targetChars: 1400 },
          ],
          hook: { type: 'reveal', text: '陌生短信发来一句话：“你祖父的表走动了吗？一百万，今晚见。”' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '点出指针永远卡在 23:57' }],
          entities: ['E1', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要提前暴露贺沉舟就是发信人'],
          authorNotes: '爽度爆表的黄金第一章。',
        },
      },
      {
        angle: 'cost',
        pitch: '为躲过一场蓄意冲向人行道的“意外车祸”，陆遥拼命连按三次怀表，耳鸣流血间看清车牌早已换假',
        cliches: [{ text: '天降神力毫发无伤', why: '没压迫感' }],
        contract: {
          title: '三秒救一命',
          summary: '街头突发暗杀级车祸，陆遥连用三次三秒回档才死里逃生，并意识到有人正在盯着他手里这块旧表。',
          change: '觉醒能力同时摸清“连超三次会反噬”铁律',
          price: '鼻血直流且撞碎了唯一一部手机',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '江城雨夜十字路口', characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }], goal: '活过失控轿车碾压', conflict: '每次回档都会引发耳鸣眩晕', turn: '第三次成功拖开身边路人程夏', directives: ['剪辑感强，电影级慢镜头'], targetChars: 2400 },
          ],
          hook: { type: 'interrupted_action', text: '被他救下的马尾姑娘掏出一张证件：“刚那三秒怎么回事？跟我走一趟。”' },
          payoffs: ['victory', 'reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '车祸瞬间旧表发出滚烫温度' }],
          entities: ['E1', 'E3', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '开篇即大片动作戏。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '黑市摊主拿假翡翠哄骗新人，陆遥利用三秒试错套出对方真实心理底价，当场反赚第一桶金',
        cliches: [{ text: '凭空透视毫无过程', why: '没爽感' }],
        contract: {
          title: '你刚才说了真话',
          summary: '陆遥闯进老街旧货摊，靠三秒倒退不断测试话术套出对方底牌，反向捡漏真正藏有奇异微光的古件。',
          change: '摸索出“用三秒做无限话术测试”的逆天玩法',
          price: '引起暗处观察者的注意',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '老街夜市', characters: [{ entity: 'E1', as: '' }], goal: '用仅剩的两千块翻身', conflict: '黑心摊主设局骗钱', turn: '用三秒反复验证反应，一锤定音捡漏真货', directives: ['爽感源自聪明微操'], targetChars: 2400 },
          ],
          hook: { type: 'mystery_object', text: '黑衣保镖拦住去路：“我们老板想聊聊你刚才捡走的那个盒子。”' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '怀表对古件产生了微弱共鸣' }],
          entities: ['E1', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '智商压制类开篇。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '玻璃会议室的门没关严，部门经理王凯把一叠报销单摔在陆遥脸上，纸角割得他脸颊微微发辣。',
          '“这批物料的亏空必须有人扛。你没背景没后台，把这字签了滚蛋，算我给你留最后一点体面。”',
          '陆遥盯着桌上那张伪造的签名，没急着吵，心里不由自主地感到了巨大的委屈和无比的愤怒。他伸手把祖父留下的停摆旧怀表从口袋里摸出来，指节刚捏紧表冠——',
          '“不想签？”王凯狞笑一声，猛地端起桌上刚泡好的滚烫枸杞茶，狠狠朝陆遥脸上泼了过来！',
          '滚水扑面的前一毫秒，挂钟秒针骤然停住。陆遥耳膜猛地嗡了一声，眼前的茶水竟像倒放的电影一样，化作千万颗水珠“嗖”地缩回了纸杯！',
          '三、二、一。',
          '王凯狞笑着刚要端起杯子，眼神却还停在原处。陆遥不动声色往左撤了半步，顺手把那份夹着真实收据的蓝皮文件往王凯身前推了三寸。',
          '“哗啦！”满满一杯滚茶稳稳浇进了王凯自己的西装裤裆，顺带把那页藏在底下的阴阳合同泡得一清二楚。',
          '王凯惨叫着蹦起来，办公室外十几个同事齐刷刷扒着玻璃看了进来。陆遥拎起旧背包，微笑着把辞职信轻轻压在茶杯旁：“王经理，刚才就想提醒您，茶烫，端稳点。顺便说一句，我口袋里那份原件已经拍好发给审计部了。”',
          '走出写字楼时，江城刚下完一阵冷雨。陆遥甩了甩发麻的耳垂，低头看了一眼掌心那块旧怀表——停在 23:57 整整十年的银壳指针，刚刚居然微微抖了一下。',
          '就在这时，手机屏忽然亮起，一条没有任何号码备注的陌生短信跳了出来：“你祖父的表走动了吗？一百万，今晚十一点，老街茶馆见。”',
        ].join('\n'),
        [
          '“背个锅而已，年轻人别不知好歹。”经理王凯一拍桌子，端起滚茶就往陆遥脸上泼。',
          '就在水花贴上睫毛的一刹那，陆遥怀里那块停摆十年的旧怀表烫得吓人。眼前的一切骤然倒退三秒——水珠倒飞回杯里，经理的骂声缩回喉咙。',
          '陆遥眨了眨眼，侧身半步顺手一拨，那杯滚茶一滴不落泼在了王凯自己裤裆上，还浇透了藏在文件夹底下的假账原件。',
          '全办公室瞬间安静了三秒，随后爆出一阵压不住的窃笑。',
          '陆遥舒舒服服背起包下楼，刚走到地铁口，耳鸣刚消，手机就弹出一条匿名短信：“表开始走了？一百万，今晚见。”',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '高频套话',
          severity: 'warning',
          message: '“不由自主地感到了巨大的委屈和无比的愤怒”偏直白口号化，用反击前的冷静动作更有爽感。',
          quote: '陆遥盯着桌上那张伪造的签名，没急着吵，心里不由自主地感到了巨大的委屈和无比的愤怒。',
          para: 3,
          evidence: [],
          suggestion: '删掉直白情绪词，用冷笑、拍开假单子等干脆动作替代。',
          fixOptions: [
            {
              text: '陆遥盯着桌上那张歪歪扭扭的伪造签名，气极反笑，指节把口袋里那块冰凉的旧怀表攥得咯吱轻响。',
              note: '爽文蓄力版（推荐）',
            },
            {
              text: '陆遥盯着那行拙劣的仿写签名，连呼吸都没乱。他慢慢把口袋里的旧怀表扣进掌心，眼神一点点冷了下来。',
              note: '冷峻压制版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '规则边界提示',
          severity: 'info',
          message: '这里首次触发“三秒回档”，建议补一句“嘴唇发干/耳垂发麻的轻微代价”，呼应后文连超三次流鼻血的限制规则。',
          quote: '三、二、一。',
          para: 6,
          evidence: [],
          suggestion: '点出三秒倒计时后身体出现轻微负荷，增强真实感。',
          fixOptions: [
            {
              text: '三、二、一。耳膜像针扎似的一疼，世界稳稳停在了三秒前。',
              note: '轻代价伏笔版（推荐）',
            },
            {
              text: '三、二、一。鼻端涌起一丝微弱的铁锈味，时间正好倒回经理端杯之前。',
              note: '强化悬念版',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '陆遥在被经理王凯诬陷泼茶瞬间，首次触发祖父旧怀表的三秒回档能力', evidence_quote: '眼前的茶水竟像倒放的电影一样，化作千万颗水珠“嗖”地缩回了纸杯！', evidence_para: 5, risk: 'high' },
          { kind: 'event', summary: '陆遥反将滚茶引泼至王凯身上并曝光假账，潇洒辞职', evidence_quote: '满满一杯滚茶稳稳浇进了王凯自己的西装裤裆', evidence_para: 8, risk: 'low' },
          { kind: 'state', summary: '停摆十年的银壳旧怀表指针发生首次微颤', evidence_quote: '停在 23:57 整整十年的银壳指针，刚刚居然微微抖了一下。', evidence_para: 10, risk: 'medium' },
          { kind: 'thread', summary: '埋下主线钩子：神秘匿名短信出价一百万约见旧表持有者', evidence_quote: '你祖父的表走动了吗？一百万，今晚十一点，老街茶馆见。', evidence_para: 11, risk: 'high' },
        ],
        newEntities: [
          { name: '王凯', type: 'character', description: '陆遥前部门经理，企图栽赃假账泼茶羞辱陆遥，当场社死。' },
          { name: '老街茶馆', type: 'location', description: '神秘匿名短信约定的交易地点。' },
        ],
      },
    },
  },

  /* ──────────────────────────── 5. 仙侠长生 ──────────────────────────── */
  {
    id: 'xianxia',
    label: '仙侠长生',
    tagline: '苟道、因果、岁月与求真',
    hooks: [
      '种一株灵草能换十年寿元',
      '送走十代掌门我还是杂役',
      '修仙界其实是一本快写崩的旧谱',
      '我炼出的废丹全成了上古禁药',
      '天道算漏了我这个凡人',
    ],
    concepts: [
      {
        title: '长生杂役录',
        logline: '别人都抢着闯秘境争掌门，只有我在药田里安安静静种草——送走了十代自称天骄的掌门后，新掌门跪在门外求我赐一株救命草。',
        protagonist: '宋青山',
        desire: '苟到把所有曾想杀他夺田的大能全都活生生熬进坟墓，看尽人间千年沧海',
        coreConflict: '越长寿，身边熟悉的人越会先一步化作黄土；而真正盯上他寿元的古老老怪物也在暗中苏醒',
        engine: '跨世代“时间碾压”爽感无敌，每一卷换一代风流人物，唯有药田里那个年轻人依旧温和倒茶',
        differentiators: ['极具岁月厚度与高级苟道爽感，不降智不无脑打斗', '每收一个小辈就能牵出百年后一段史诗回响'],
        risks: ['跨时间跳跃时注意保留情感锚点，别变成冷漠流水账'],
      },
      {
        title: '废丹成禁',
        logline: '炼丹房里人人都笑我是炸炉之王，直到某天魔尊潜入宗门偷吃了我扫出来的废丹渣，当场突破渡劫期跪在地上喊我师祖。',
        protagonist: '许清晏',
        desire: '用满屋子没人要的废丹渣，安安静静攒够买下一座独立灵山的钱',
        coreConflict: '他的废丹威力逆天却极不稳定，一旦传出去全修仙界都会抓他当人形炼丹炉',
        engine: '一边拼命捂住马甲一边卖“保健药丸”暴富，轻松又上头',
        differentiators: ['反差喜剧感极佳，每颗废丹都能爆出意想不到的神效', '稳健经营与爆笑误会交织'],
        risks: ['保持反派智商在线，让误会有逻辑支撑'],
      },
      {
        title: '旧谱补天',
        logline: '飞升雷劫降临那夜，我看穿整座修仙界其实是一本快写崩的古老仙谱——而我手里恰好握着唯一一支能涂改错字的朱笔。',
        protagonist: '谢知秋',
        desire: '在天道自我清洗之前，把那些被写死的好人一个一个改活过来',
        coreConflict: '每改一个字就会惹来原著规则的反噬，甚至把自己变成整方天地的最大漏洞',
        engine: '元叙事惊艳设定，每次改命都是高智商与天道的棋局博弈',
        differentiators: ['脑洞极新，耳目一新感直接拉满', '悲壮与潇洒并存'],
        risks: ['把改字规则限制写严密，防战力失控'],
      },
    ],
    world: {
      premise: '太虚宗开山祖师当年飞升失败化道前，把真正的长生药脉藏在了看似最贫瘠的丙字七号废药田里，并立下禁制——唯有不争不抢、活过三百岁的人才能看见那颗长生古种。',
      endingDirection: '宋青山送走最后一位执着杀伐的旧仙帝，把千年积攒的灵草分撒人间凡界，以不争之姿证得真正无缺的逍遥长生。',
      powerSystem: {
        name: '岁功四重',
        levels: [
          { name: '惜气', meaning: '养寿匿息，看起来永远只是炼气三层的普通药农。' },
          { name: '蓄春', meaning: '每枯荣一茬灵草便凝一缕青木寿元，伤病瞬愈。' },
          { name: '藏秋', meaning: '表面衰老迟钝，实则随手弹出的草籽可压制元婴大修。' },
          { name: '长青', meaning: '岁月至此不再留痕，坐看宗门兴衰如云卷云舒。' },
        ],
      },
      rules: [
        { category: '苟道铁律', text: '绝不在人前显露超过炼气三层的气息，打得过就偷偷埋，打不过就立刻搬家', boundary: '一时冲动当众炫耀实力', cost: '引来寿元将尽的老怪物夺舍围杀', authorOnly: false },
        { category: '灵田规矩', text: '以寿元换来的灵草不可强卖给恶徒，因果逆转必损自身道基', boundary: '滥种禁草谋取暴利', cost: '药田枯萎并折损百年寿元', authorOnly: false },
        { category: '太虚暗规', text: '每隔百年总有老祖秘访丙字七号田，表面巡视实则暗中寻找续命真药', boundary: '宋青山在寿宴上露了返老还童破绽', cost: '被闭关老祖亲自锁定追查', authorOnly: true },
      ],
      entities: [
        {
          key: 'song',
          type: 'character',
          name: '宋青山',
          tier: 'core',
          aliases: ['宋老汉', '丙七药农'],
          secretAliases: [],
          profile: {
            role: '主角 / 隐世长生药农',
            desire: '安安静静种草看花，送走所有爱打打杀杀的急性子',
            fear: '又一个曾给他送过梨的小辈寿终正寝',
            flaw: '极度怕麻烦，但答应过死人的小事哪怕隔三百年也会办完',
            speech: {
              habits: ['语气永远不急不缓', '爱拿种菜节气打比方'],
              avoids: ['从不告诉别人自己到底多少岁了'],
              liesBy: '顺手咳两声装作身子骨不行了',
              samples: [
                '打打杀杀多累啊，不如喝杯灵茶，等他急着突破走火入魔。',
                '这位掌门看着面熟……哦，当年你太师祖还偷过我田里的萝卜。',
                '活得久了才明白，赢不赢的，没活着重要。',
              ],
            },
          },
          description: '在太虚宗丙字七号药田蹲了三百年的温和杂役，永远穿着洗得发白的青布衫。',
          secretNotes: '实际上暗中已攒下近三千年青木寿元，足可硬熬死绝大多数老祖。',
        },
        {
          key: 'yun',
          type: 'character',
          name: '云昭雪',
          tier: 'core',
          aliases: ['新任掌门', '小雪'],
          secretAliases: [],
          profile: {
            role: '太虚宗第十代掌门 / 昔年受助小辈',
            desire: '守住风雨飘摇的太虚宗，别让祖师爷的心血断在自己手里',
            fear: '哪天药田里那位从不显老的先生悄无声息离开',
            flaw: '太能扛事，遇到绝境宁死不肯低头',
            speech: {
              habits: ['对谁都冷若冰霜，唯独在药田门口先理正衣冠'],
              avoids: ['不愿在宋青山面前诉苦'],
              liesBy: '把求救说成“巡查收租”',
              samples: [
                '宗门灵脉快枯了，晚辈厚颜，想向先生讨一株止血草。',
                '当年先生给过我半块烤红薯，今天太虚宗护您田地周全。',
                '他们敢动丙七药田一棵苗，我就拿这颗掌门印跟他们拼命。',
              ],
            },
          },
          description: '三百年前那个冻晕在药田边的瘦弱小姑娘，如今已是威震一方的女掌门。',
          secretNotes: '',
        },
        {
          key: 'shen',
          type: 'character',
          name: '沈枯木',
          tier: 'important',
          aliases: ['太上老祖'],
          secretAliases: ['盗寿翁'],
          profile: {
            role: '隐世闭关老祖 / 暗面猎寿者',
            desire: '在寿元彻底耗尽前夺取传说中的长生药脉',
            fear: '化作一捧再无意识的枯骨',
            flaw: '越怕死越显得癫狂多疑',
            speech: {
              habits: ['说话像枯树磨风，动辄问别人还能活几年'],
              avoids: ['忌讳别人提“天道轮回”“寿数已尽”'],
              liesBy: '以赐下仙缘为名诱骗弟子试药',
              samples: [
                '凭什么我修仙三百载白发满头，你这泥腿子连眼纹都没添一条？',
                '交出那颗草种，老夫封你做下一任太上长老。',
                '长生面前，哪来的什么同门情分！',
              ],
            },
          },
          description: '常年枯坐后山禁地的太虚宗老怪物，只剩最后三年寿元。',
          secretNotes: '暗中害死过三代察觉真相的掌门，实为“盗寿翁”。',
        },
        {
          key: 'seed',
          type: 'item',
          name: '岁华草种',
          tier: 'important',
          aliases: ['古草种'],
          secretAliases: [],
          profile: null,
          description: '埋在丙七田最深处的一枚温润青玉籽，每百年才抽出一片新叶。',
          secretNotes: '种活一茬可换十年无副作用寿元，正是开山祖师留下的真脉。',
        },
      ],
      initialStates: [
        { entityKey: 'song', attribute: 'realm', slot: '', value: '表面炼气三层（实蓄春三千年）', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'seed', attribute: 'holder', slot: '', value: '宋青山', valueNum: null, objectKey: 'song', authorOnly: false },
        { entityKey: 'yun', attribute: 'location', slot: '', value: '太虚主峰', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'yun', toKey: 'song', attribute: 'trust', value: '视作宗门最后的定海神针', score: 3, authorOnly: false },
        { fromKey: 'shen', toKey: 'song', attribute: 'hostility', value: '暗中嗅出这片药田异常生机', score: 2, authorOnly: true },
      ],
      secrets: [
        {
          text: '闭关的沈枯木正是暗中杀害前几代掌门续命的盗寿翁',
          truth: 'true',
          topicKeys: ['shen'],
          knownByKeys: ['shen'],
          revealsAlias: { entityKey: 'shen', alias: '盗寿翁' },
        },
      ],
    },
    styles: [
      {
        name: '云淡风轻苟道流',
        traits: ['岁月流转的厚重感', '温和里藏着绝对碾压', '越读越通透'],
        sample: '太虚宗大典的钟声又响了。宋青山倚在篱笆边削着一只青梨，顺手在账本上又画了一道小横线。\n这是他送走的第十位掌门。\n第一位掌门曾嫌他资质平庸，让他这辈子别指望踏入筑基；第五位掌门临终前特意摸到药田，红着眼问他到底是怎么活下来的。\n宋青山笑着递了杯热茶：“少生气，多睡午觉。”\n山风拂过竹林，新任女掌门独自踏着石阶走下山来，在药田门前规规矩矩行了个晚辈礼：“先生，宗门外来了强敌……晚辈想向您讨一根草绳。”',
      },
      {
        name: '人间烟火治愈流',
        traits: ['笔触温柔细腻', '善写跨世代羁绊', '后劲极大'],
        sample: '宋青山记得云昭雪七岁那年躲在药田边偷烤红薯，被抓到时吓得直往柴火堆里缩。\n他没赶她，只是递过去半壶凉水，顺口说：“吃慢点，烫嘴。”\n一晃三百年。当年那个小姑娘如今腰悬掌门玉印，鬓角却已添了第一缕极淡的银丝。她站在竹篱外欲言又止，宋青山不用抬头也知道宗门又出了难事。\n“进来吧，”他拍了拍石凳上的桂花，“炉上正好温着甜汤。”',
      },
      {
        name: '反差轻喜仙侠流',
        traits: ['主角装弱极稳', '对手自作聪明极惨'],
        sample: '来搜刮灵石的魔道长老一脚踹翻篱笆，冷笑道：“老东西，看你这弱鸡样，赶紧把值钱的灵草交出来！”\n宋青山哎哟一声捂着腰往后缩：“仙师饶命，我这就炼气三层，田里就几棵普通狗尾巴草。”\n长老冷哼一声刚伸手去拔，只听“啪”地一声轻响——那株“狗尾巴草”抽了他一耳光，顺带把这位金丹老祖拍飞进了三里外的藕塘里。\n宋青山叹了口气，默默拿锄头把篱笆扶正：“都说了别乱拔，脾气大得很。”',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 十代掌门', goal: '送走第九代并护住丙七药田，帮第十代掌门云昭雪熬过外敌压境', gainLoss: '得全宗唯一忠诚后辈，却被禁地老祖第一次嗅出异样', endState: '随手一根青草震退魔宗长老，全宗悄然流传“药田传说”' },
        { title: '第二卷 暗中熬仙', goal: '周旋于寿元将尽的盗寿翁与各大老怪物之间，不动声色把敌人都熬垮', gainLoss: '收获百年难遇灵脉，也目送故友逐一老去', endState: '沈枯木孤注一掷夺田，反被药田千年青木大阵当场耗干' },
        { title: '第三卷 长青人间', goal: '拒绝伪飞升诱惑，打开长生药脉普惠苍生', gainLoss: '破除天道收割旧规', endState: '千秋如梦，药田茶香长存' },
      ],
      plotlines: [
        { title: '药田长生种', kind: 'mystery', description: '解开开山祖师将真药脉藏在废田里的真正布局。', secretNotes: '原来飞升天门本就是一场收割寿元的骗局。' },
        { title: '熬死所有敌人', kind: 'growth', description: '主角不争锋芒，靠绝对寿元与底牌反杀一切野心家。', secretNotes: '' },
        { title: '三百年一盏茶', kind: 'relationship', description: '跨世代守护与重逢的温情长线。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '记满名字的旧木牌', description: '宋青山床头挂着九块已经磨圆的旧桃木牌。', secretAnswer: '记录着每一位曾经善待过他的短命故人，终章汇成众生愿力。', importance: 3, plantInVolume: 1, resolveInVolume: 3 },
        { type: 'promise', title: '后山禁地的干枯气息', description: '每年霜降之夜，后山总传来一股抽干生机的冷风。', secretAnswer: '沈枯木暗中尝试续命邪阵的泄漏。', importance: 2, plantInVolume: 1, resolveInVolume: 2 },
      ],
    },
    units: {
      units: [
        {
          title: '草绳镇强敌',
          goal: '继续隐瞒实力，在不露锋芒的前提下保住第十代掌门与药田',
          obstacle: '敌宗金丹长老上门逼宫，内门长老暗中倒戈',
          climax: '借一根看似普通的青草绳，让不可一世的来客跪着爬出山门',
          outcome: '外敌仓皇撤退，宋青山在山脚继续喝茶削梨',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'reveal', text: '送走第十代掌门，一株灵草续命十年震撼开局' },
            { position: '第3章', type: 'victory', text: '借普通草绳暗中化解金丹逼宫' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '第十位掌门来敲门', beat: '三百年钟响，新任女掌门云昭雪踏阶而下恭敬求草，顺带引出丙七药田“一草十年寿”的恐怖秘密。', isKey: true },
        { title: '多嘴的内门执事', beat: '趋炎附势的执事欲趁乱抢占灵田，被宋青山三句闲聊引得他自己暴露私通外敌。', isKey: true },
        { title: '顺手借根草绳', beat: '强敌金丹长老登门逼宫，云昭雪不肯低头，宋青山假装路过递出草绳瞬间镇散杀招。', isKey: true },
        { title: '红薯与银丝', beat: '雨夜喝茶叙旧，宋青山暗中将一缕温和寿元融进热汤里替她延缓暗伤。', isKey: false },
        { title: '霜降冷风', beat: '后山禁地悄然透出枯败邪气，沈枯木的眼线第一次摸到了竹篱外。', isKey: false },
        { title: '新挂的第十块木牌', beat: '宋青山整理故旧物件，发现当年祖师留下的残缺手札夹着半张天门图。', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '宋青山刚收割完一株百年灵草换来十年寿元，曾经受过他半块红薯的新任女掌门就哭着跑下山求救',
        cliches: [{ text: '主角立刻拔剑装逼秒杀全场', why: '违背苟道核心味道' }],
        contract: {
          title: '第十位掌门来敲门',
          summary: '宋青山在丙七药田安静画下“送走第九代掌门”的记号，并收获十年寿元。随后新掌门云昭雪带着重伤登门求助，揭开敌宗逼宫与后山异动的双重危机。',
          change: '确立长生种草核心金手指与跨世代师友情感钩子',
          price: '药田隐蔽性首次面临考验，后山老怪物产生怀疑',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '丙七药田', characters: [{ entity: 'E1', as: '' }], goal: '安静收割成熟灵草续寿', conflict: '主峰钟声急响打破平静', turn: '确认又熬死一位老对手并账面再添十年寿元', directives: ['写出淡淡的岁月沧桑与苟道满足感'], targetChars: 1500 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '丙七药田', characters: [{ entity: 'E1', as: '' }, { entity: 'E2', as: '' }], goal: '帮昔年小姑娘度过眼前难关而不暴露实力', conflict: '敌宗来势汹汹且云昭雪重伤难撑', turn: '随手泡的一杯“普通杂茶”稳住掌门生机', directives: ['温情里藏着绝对实力反差'], targetChars: 1500 },
          ],
          hook: { type: 'reveal', text: '远方禁地山巅，一双干枯浑浊的老眼忽然睁开，死死望向了丙七药田' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '结尾让墙上九块旧桃木牌入镜' }],
          entities: ['E1', 'E2', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['不要提前暴露沈枯木就是盗寿翁'],
          authorNotes: '高级长生味十足，一秒把读者留进氛围里。',
        },
      },
      {
        angle: 'cost',
        pitch: '为救当年那个小女孩，宋青山忍痛拔掉一株尚未彻底成熟的灵草，折损三年寿元反手镇住宗门动乱',
        cliches: [{ text: '顺手无限掏出仙丹毫无成本', why: '没分量' }],
        contract: {
          title: '折三年又何妨',
          summary: '宋青山一向奉行苟命第一，却在云昭雪濒死之际破例提前拔草救人，付出微损道基的代价。',
          change: '立住主角“看似怕事，实则极重情义”的人设弧光',
          price: '损失尚未完全成熟的一茬青木寿元',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '丙七药田', characters: [{ entity: 'E1', as: '' }, { entity: 'E2', as: '' }], goal: '救回一口气的年轻掌门', conflict: '草未熟透强拔会反噬', turn: '果断拔草救人并隐藏灵气波动', directives: ['克制而感人'], targetChars: 2400 },
          ],
          hook: { type: 'countdown', text: '门外山道传来急促脚步声——敌宗使者提前到了。' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '拔草处露出一角古玉石碑' }],
          entities: ['E1', 'E2'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '情感张力拉满。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '外宗使者趾高气昂来收灵草，压根不知道眼前这个咳嗽打颤的“老杂役”，正是三百年前顺手救过他老祖的先生',
        cliches: [{ text: '喊破身份让全场下跪', why: '略俗' }],
        contract: {
          title: '你家太师祖欠我半杯茶',
          summary: '魔宗金丹执事欺上门来，宋青山咳嗽着端茶讲了几句陈年旧事，吓得对方脸色惨白连夜逃窜。',
          change: '极致信息差装弱反杀，爽点干脆',
          price: '引起暗处更高层老怪物的注意',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '丙七药田', characters: [{ entity: 'E1', as: '' }], goal: '不动手就劝退狂妄来客', conflict: '对方动辄要拆田杀人', turn: '轻飘飘说出对方祖传功法只有创始人和他才知道的破绽', directives: ['举重若轻，笑里藏威'], targetChars: 2400 },
          ],
          hook: { type: 'mystery_object', text: '逃走的使者慌忙落下一枚染血的禁地玉简' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '提及后山老东西们越来越不安分' }],
          entities: ['E1'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '经典长生苟道爽开局。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '主峰上的丧钟敲完第九响时，宋青山刚给丙字七号药田里的青玉苗浇完最后半瓢晨露。',
          '他拍了拍沾满泥土的粗布衣角，顺手从屋檐底下取出一块磨得发圆的小木牌，在背面刻下新一行细字——“第九代掌门，享年两百一十四岁”。',
          '三百年了。他依然是个炼气三层的杂役，还是那副温和不争的模样。可那些当年骂他“毫无仙缘”、争得头破血流的大人物，如今都已化成了一捧安静的黄土。',
          '药田最深处那株岁华草悄然绽出一片温润新叶，化作一缕极淡的翠光钻进他的腕骨。账面上，又安安稳稳多了十年寿元。',
          '宋青山舒了口气，正准备削只青梨泡壶热茶，心里却不禁感慨万千，觉得世事真是无常得很。',
          '竹篱门外，忽然传来一阵极轻却稳的脚步声。宋青山连头都没抬——全宗上下能踩着露水走到这里而不吵醒麻雀的人，如今只剩一个。',
          '新任女掌门云昭雪在篱笆外站定，先小心翼翼理平了衣袍上的血痕，才拱手行了一礼：“先生，宗门外来了黑煞谷的三位长老，点名要割去半座灵山。”',
          '三百年前那个饿晕在田垄边、抱着半块烤红薯呜呜直哭的小丫头，如今鬓角也生出第一缕浅白霜丝了。',
          '宋青山放下小刀，指了指石凳：“坐吧，先喝口热茶。打架的事不急，黑煞谷现任谷主叫陈默对吧？当年他师父偷我半瓢灵水，还欠着个账没还呢。”',
          '云昭雪微怔，捧起那杯看似普通的杂草茶抿了一口，瞬间只觉体内压了半月的暗伤竟像遇上春雨的冻土般融化开来！',
          '就在茶杯放回石桌的一瞬，后山禁地最深处，一双枯槁浑浊、几乎闭死了五十年的眼睛，陡然缓缓睁开，穿过重重云雾望向了这片平凡无奇的药田。',
        ].join('\n'),
        [
          '“铛——铛——”九声悠长丧钟荡过太虚宗山谷。',
          '宋青山头也没抬，继续给田里的青玉草松土。他在这片废药田蹲了整整三百年，送走了九位豪情万丈的掌门，也顺手攒下了三千年不敢告诉任何人的寿元。',
          '新上任的第十代掌门云昭雪捂着肋下伤口，默默站在篱笆外没有贸然叩门。三百年前她还是个偷烤红薯的小乞儿，如今已是全宗最后一道堤坝。',
          '“进来吧，茶刚温好。”宋青山笑着递过去一碗清亮草茶。不过半盏茶功夫，云昭雪骇然发觉自己卡了十年的内伤居然悄无声息痊愈了大半。',
          '宋青山却轻轻叹了口气，目光望向云雾笼罩的后山禁地：“喝完早点回去，别叫那几个老东西嗅着味道了。”',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '高频套话',
          severity: 'warning',
          message: '“不禁感慨万千，觉得世事真是无常得很”偏直白总结，改成盯着那排木牌的轻描淡写动作更有长生余味。',
          quote: '宋青山舒了口气，正准备削只青梨泡壶热茶，心里却不禁感慨万千，觉得世事真是无常得很。',
          para: 5,
          evidence: [],
          suggestion: '用木牌挂回原位、随手多备一只茶杯等细节带出岁月沧桑。',
          fixOptions: [
            {
              text: '宋青山舒了口气，将第九块桃木牌轻轻挂回屋檐下排成一列，微风吹过，木牌相撞发出极轻的空响。他转头削起青梨，温着一壶老茶。',
              note: '岁月余味版（推荐）',
            },
            {
              text: '宋青山把新刻的木牌挂好，顺手掸了掸上面沾着的灰。争了一辈子山头，最后不过是门檐下巴掌宽的一片木头。',
              note: '通透点题版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '人物伏笔核对',
          severity: 'info',
          message: '宋青山当众提及“黑煞谷陈默的师父欠账”，建议稍作收敛，更好保持“苟道低调”的核心人设魅力。',
          quote: '黑煞谷现任谷主叫陈默对吧？当年他师父偷我半瓢灵水，还欠着个账没还呢。',
          para: 9,
          evidence: [],
          suggestion: '点到为止、只说“先歇着我帮你写张旧条”，留足神秘感。',
          fixOptions: [
            {
              text: '“坐吧，先喝口热茶。打架的事不急，黑煞谷谷主要是讲点旧情，看见我当年留给他的半张字条，大概会自己退回去。”',
              note: '云淡风轻版（推荐）',
            },
            {
              text: '“坐吧，先喝口热茶。山外那些小辈脾气急，你把这包晒干的杂草带回去熏熏，保准他们不想打了。”',
              note: '苟道装弱版',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '太虚宗第九代掌门逝世，宋青山刻下第九块桃木牌并收获十年寿元', evidence_quote: '账面上，又安安稳稳多了十年寿元。', evidence_para: 4, risk: 'low' },
          { kind: 'event', summary: '第十代掌门云昭雪带伤造访丙七药田求助，外敌黑煞谷逼宫', evidence_quote: '先生，宗门外来了黑煞谷的三位长老，点名要割去半座灵山。', evidence_para: 7, risk: 'medium' },
          { kind: 'state', summary: '云昭雪饮下草茶后压了半月的暗伤神奇融化痊愈', evidence_quote: '瞬间只觉体内压了半月的暗伤竟像遇上春雨的冻土般融化开来！', evidence_para: 10, risk: 'medium' },
          { kind: 'thread', summary: '危险伏笔：后山禁地某位沉睡五十年的老怪物陡然睁眼盯向药田', evidence_quote: '一双枯槁浑浊、几乎闭死了五十年的眼睛，陡然缓缓睁开', evidence_para: 11, risk: 'high' },
        ],
        newEntities: [
          { name: '九块旧桃木牌', type: 'item', description: '挂在宋青山屋檐下、记录历代故人岁数的木牌。' },
          { name: '黑煞谷', type: 'location', description: '正上门逼宫夺取灵山的敌对宗门。' },
        ],
      },
    },
  },

  /* ──────────────────────────── 6. 历史权谋 ──────────────────────────── */
  {
    id: 'history',
    label: '历史权谋',
    tagline: '博弈、人心、账本与大势',
    hooks: [
      '从一份亏空军饷账本掀翻满朝',
      '被发配边镇的小县令截胡粮道',
      '假死替身被迫登上龙椅',
      '用现代复式记账法查倒权相',
      '全朝堂只有我提前知道那场大旱',
    ],
    concepts: [
      {
        title: '亏空册',
        logline: '全朝文武都忙着争权站队，只有我这个户部九品小吏翻出了一本对不上三两碎银的旧账——顺着这三两银子往深里查，牵出了半个朝堂的掉头大案。',
        protagonist: '沈知衡',
        desire: '借这本能把权贵逼疯的真实账册，替被诬陷斩首的恩师洗清百年污名',
        coreConflict: '每多翻一页账就会多得罪一座豪门，手中无兵无权，全靠借刀杀人和公开阳谋保命',
        engine: '从边县粮税一路查到内阁军饷，层层剥皮见血，爽点源自极致的逻辑与人心算计',
        differentiators: ['没有玄幻开挂，纯靠账本与人心降维打击权相', '台词犀利克制，权谋质感媲美顶级历史剧'],
        risks: ['银两粮食数据前后必须严格自洽，绝不能算错账'],
      },
      {
        title: '边镇截粮录',
        logline: '被贬去极北苦寒边镇的七品县令，接到朝廷密诏“严守空城三个月”——我转头一把火假烧粮仓，反手把敌国谍子与贪腐监军一锅端了。',
        protagonist: '陆景明',
        desire: '以一座烂泥边的穷县为跳板，让朝堂上那些算计他的人亲眼看见谁才是棋手',
        coreConflict: '大旱将至、军饷断绝、边将虎视眈眈，一步走错全城陪葬',
        engine: '基建攒粮与朝堂阳谋双线齐飞，爽感沉厚过瘾',
        differentiators: ['接地气的古代财政后勤爽文，聪明人不讲废话'],
        risks: ['别把对手写成纯粹傻瓜'],
      },
      {
        title: '假龙袍',
        logline: '真皇帝在南巡途中死于刺杀，作为替身的我本该殉葬——可权相看着我的脸笑出了声：“坐上去吧，明天早朝演得像一点。”',
        protagonist: '赵宁',
        desire: '在权相和太后的双面绞杀里假戏真做，把这具傀儡皇位坐成千古真局',
        coreConflict: '每晚都要防着枕边人与身边太监察觉破绽，同时借权相的手剪除羽翼',
        engine: '极致身份悬疑 + 刀尖权谋博弈，每章都在生死钢丝上翻盘',
        differentiators: ['开局就是满朝文武面前的高压演技大戏', '每回反转都让人拍案叫绝'],
        risks: ['把真假皇帝记忆差处理严密'],
      },
    ],
    world: {
      premise: '三年前北境黑水关惨败并非粮草误期，而是当朝户部尚书与右相联手把八十万石军粮倒卖给了私盐漕帮，沈知衡恩师正是因为核出那三两银子的尾差而惨遭灭口。',
      endingDirection: '沈知衡当众在金銮殿展开用复式记账重排的铁证红册，逼得满朝沉默、权相俯首，新朝重订清平税律。',
      powerSystem: {
        name: '朝局四阶',
        levels: [
          { name: '算账', meaning: '靠细微票据与仓耗漏洞站稳脚跟，能保命却难越级撼动巨头。' },
          { name: '借势', meaning: '巧妙借御史台与边军之怒递刀，借朝堂风波扫除中层爪牙。' },
          { name: '做局', meaning: '主动抛出一份假账引蛇出洞，让敌派自己狗咬狗撕破体面。' },
          { name: '执衡', meaning: '手中握有天下粮赋命脉，一言可定一州沉浮。' },
        ],
      },
      rules: [
        { category: '大胤税律', text: '凡加盖户部骑缝朱印的亏空案卷，一旦当朝呈交御前，三司必须限期十日彻查', boundary: '无实印空口举报大臣', cost: '反以诬告罪论斩弃市', authorOnly: false },
        { category: '官场铁律', text: '手握证据切忌孤身告御状，先让利益受损的另一派拿到一半副本才不会死在半路', boundary: '傻乎乎单刀直入面圣', cost: '人未出宫门就先暴毙', authorOnly: false },
        { category: '内阁暗规', text: '黑水关真实运粮私册只有一份，锁在右相府书房暗格里并盖有漕帮私印', boundary: '草率强闯相府搜证', cost: '反被栽赃刺杀并牵连九族', authorOnly: true },
      ],
      entities: [
        {
          key: 'shen',
          type: 'character',
          name: '沈知衡',
          tier: 'core',
          aliases: ['沈司务'],
          secretAliases: [],
          profile: {
            role: '主角 / 户部九品小吏',
            desire: '掀开黑水关军饷黑账，替蒙冤恩师正名',
            fear: '这本账本真翻开的那天，连自己唯一信任的边军将军也会牵连其中',
            flaw: '太较真，明明退一步就能安稳升官，却死活咽不下那口气',
            speech: {
              habits: ['开口报数精确到厘毫', '越生气说话越客气'],
              avoids: ['不愿在外人面前提恩师临终前那封信'],
              liesBy: '故意把大案说成一笔极小的笔误',
              samples: [
                '大人别慌，小的没查谋反，就查这三两七钱银子去哪儿吃茶了。',
                '人嘴能编出十万句忠义，算盘珠子从不替谁撒谎。',
                '这本账一旦递上去，就不是掉我一个人的乌纱帽了。',
              ],
            },
          },
          description: '穿着洗旧青衫的年轻户部小吏，袖口永远沾着算盘珠的包浆与淡墨。',
          secretNotes: '熟稔一套别人闻所未闻的双栏复式记账法，一眼便能挑破假账。',
        },
        {
          key: 'pei',
          type: 'character',
          name: '裴慎之',
          tier: 'core',
          aliases: ['裴右相'],
          secretAliases: ['东篱先生'],
          profile: {
            role: '当朝右相 / 顶级权谋对手',
            desire: '稳住门阀世家百年根基，掌控新朝赋税实权',
            fear: '黑水关当年私印流出，引得北境十万边军兵变',
            flaw: '认为天下一切理想最终都能用官位与银子买通',
            speech: {
              habits: ['言辞温雅如春风', '爱在品茶间隙决定别人生死'],
              avoids: ['从不正面碰“军粮损耗”四个字'],
              liesBy: '称赞对方“国之栋梁”，转头外放死地',
              samples: [
                '水至清则无鱼。知衡，你还年轻，得学会睁一只眼闭一只眼。',
                '三两银子的尾差，值得你拿全家老小的锦绣前程去填吗？',
                '这盘棋缺个懂账的执子人，本相愿意破例提拔你。',
              ],
            },
          },
          description: '执掌朝局二十年的文臣领袖，须发半白，气度渊渟岳峙。',
          secretNotes: '暗中操控私盐漕帮、瓜分八十万石军粮的真正操盘手“东篱先生”。',
        },
        {
          key: 'wei',
          type: 'character',
          name: '魏青霜',
          tier: 'core',
          aliases: ['魏御史'],
          secretAliases: [],
          profile: {
            role: '都察院女御史 / 锋利盟友',
            desire: '查清北境亡兄那一营为何整整七日没有接到一颗粮米',
            fear: '刚正不阿最后却斗不过一张编织了二十年的利益大网',
            flaw: '锋芒太露，容易被老狐狸当成出头鸟枪打',
            speech: {
              habits: ['干脆狠辣，不讲客套寒暄'],
              avoids: ['从不在人前哭泣或示弱'],
              liesBy: '装作鲁莽激怒对手先露马脚',
              samples: [
                '你负责把账算死，我负责在金銮殿上替你敲响那面登闻鼓。',
                '死都死过一回的人了，我还怕他一个右相？',
                '三日内拿到原印，少一个字我都陪你去天牢坐着。',
              ],
            },
          },
          description: '破例入都察院的冷面女御史，总佩一块先帝亲赐的旧铁牌。',
          secretNotes: '',
        },
        {
          key: 'ledger',
          type: 'item',
          name: '黄绫亏空册',
          tier: 'important',
          aliases: ['旧账册'],
          secretAliases: [],
          profile: null,
          description: '库房霉角翻出的一本残缺水运粮册，封皮盖着半枚骑缝朱印。',
          secretNotes: '夹页水渍处用明矾暗写了漕帮分赃的代号“东篱”。',
        },
      ],
      initialStates: [
        { entityKey: 'shen', attribute: 'realm', slot: '', value: '算账（户部九品）', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'ledger', attribute: 'holder', slot: '', value: '沈知衡', valueNum: null, objectKey: 'shen', authorOnly: false },
        { entityKey: 'pei', attribute: 'location', slot: '', value: '内阁值房', valueNum: null, objectKey: null, authorOnly: false },
      ],
      relations: [
        { fromKey: 'shen', toKey: 'wei', attribute: 'trust', value: '暗中结盟的锋利剑鞘组合', score: 2, authorOnly: false },
        { fromKey: 'pei', toKey: 'shen', attribute: 'hostility', value: '已察觉此人翻到了不该看的旧页', score: 2, authorOnly: true },
      ],
      secrets: [
        {
          text: '右相裴慎之就是暗中分赃八十万石军粮的幕后东篱先生',
          truth: 'true',
          topicKeys: ['pei'],
          knownByKeys: ['pei'],
          revealsAlias: { entityKey: 'pei', alias: '东篱先生' },
        },
      ],
    },
    styles: [
      {
        name: '冷峻权谋剧流',
        traits: ['句句暗藏机锋', '细节扎实有厚重感', '像追顶级权谋大剧'],
        sample: '雨打在户部架阁库的破窗纸上，发出细密的沙沙声。沈知衡吹熄半截蜡烛，却把手指稳稳按在了那本发潮的黄绫账册上。\n别人看账只看总数，总数平了就算过关。可他用两栏重排了一遍，竟然挑出了一笔整整少了“三两七钱”的荒唐损耗。\n边军八十万石军粮里，三两银子连颗尘埃都算不上。\n可当沈知衡把那页沾着水渍的纸对着残灯斜照过去时，纸背上缓缓浮出了一枚只有漕帮大当家才敢用的暗朱印——“东篱”。\n廊外忽有皮靴声不紧不慢停在门前，掌柜笑道：“沈大人，右相府送了碗参汤，问您今晚忙不忙。”',
      },
      {
        name: '锋利市井账房流',
        traits: ['算盘声里见刀光', '节奏明快带反讽'],
        sample: '户部侍郎拍着桌子怒喝：“你一个九品小吏，凭什么说我去年修河堤报假账？”\n沈知衡不慌不忙掏出算盘，哗啦拨了三下：“大人，去年六月连旱四十天，您报的账上却写着运粮船因暴雨倾覆沉了六万斤大米。”\n大厅骤然一静。\n沈知衡拱手微笑：“大人要是能把那场雨请出来给小的瞧瞧，小的明天就辞官回家种田。”',
      },
      {
        name: '克制悲壮史诗流',
        traits: ['格局宏阔', '人物风骨极立'],
        sample: '魏青霜把先兄那枚沾满干血的铁甲残片拍在案上，声音冷静得可怕：“黑水关七百弟兄不是输在北狄骑兵手里，是饿死在等不到运粮船的第七天夜里。”\n沈知衡合上那本厚重的旧册，抬眼望向窗外亮着灯火的内阁高墙。\n“将军们流干了血，”他轻声说，“那咱们就用这支毛笔，替他们把这笔账算到天亮。”',
      },
    ],
    outline: {
      volumes: [
        { title: '第一卷 三两银子的局', goal: '从一份微不足道的尾差撕开户部假账，保住性命并与御史魏青霜结盟', gainLoss: '得铁证副本与女御史联盟，被裴右相正式纳入棋局', endState: '当众扳倒户部侍郎，首次在朝堂立住脚跟' },
        { title: '第二卷 漕帮暗线', goal: '追查“东篱”暗印来历，反手借边军之怒逼出真正黑手', gainLoss: '升任巡盐御史，却陷入右相府与漕帮连环刺杀', endState: '在北境军帐亮出真册，引爆满朝震荡' },
        { title: '第三卷 清平账簿', goal: '金銮殿当庭对账，掀翻二十年门阀蠹虫', gainLoss: '沈知衡以一己清名守住天下仓廪清平', endState: '新税颁行，人间少一分苛捐' },
      ],
      plotlines: [
        { title: '黑水关军饷案', kind: 'mystery', description: '追查八十万石军粮去向与恩师被害真相。', secretNotes: '最终指向右相裴慎之与私盐漕帮。' },
        { title: '小吏破大局', kind: 'growth', description: '无兵无权者如何以阳谋撬动庞然大物。', secretNotes: '' },
        { title: '一账一刀', kind: 'relationship', description: '沈知衡与魏青霜从互相提防到生死同盟。', secretNotes: '' },
      ],
      threads: [
        { type: 'foreshadow', title: '纸背暗字“东篱”', description: '黄绫册夹页遇光隐现半枚模糊暗印。', secretAnswer: '右相私庄与漕帮往来的绝密代号。', importance: 3, plantInVolume: 1, resolveInVolume: 2 },
        { type: 'promise', title: '恩师遗留的空算盘', description: '恩师被抄家前托人送出一把少了一颗珠子的旧算盘。', secretAnswer: '缺珠处藏着开启旧档暗格的微小铜钥。', importance: 2, plantInVolume: 1, resolveInVolume: 2 },
      ],
    },
    units: {
      units: [
        {
          title: '参汤与算盘',
          goal: '熬过右相府派人送来的第一轮温和试探，把副本安全送进都察院',
          obstacle: '户部侍郎连夜焚毁原档，杀手早已盯上沈知衡归途',
          climax: '在朝堂早议用“旱天翻船”铁证当众绝杀侍郎',
          outcome: '侍郎下狱，右相微笑提拔沈知衡贴身办差——真正的猫鼠戏开场',
          estChapters: 6,
          payoffPlan: [
            { position: '第1章', type: 'reveal', text: '三两七钱尾差撕出“东篱”暗印，右相送汤试探' },
            { position: '第3章', type: 'victory', text: '早朝当庭甩出旱天沉粮死账扳倒侍郎' },
          ],
          plantThreads: ['F1'],
          resolveThreads: [],
          newThreads: [],
        },
      ],
    },
    beats: {
      chapters: [
        { title: '三两七钱的暗印', beat: '沈知衡雨夜重算黑水关旧册，挑出三两七钱尾差并照出“东篱”暗印，门外却恰在此时送来了右相府的热参汤。', isKey: true },
        { title: '旱天里翻了船', beat: '魏青霜深夜截住欲销毁副本的沈知衡，两人拍板用那笔可笑的“六月暴雨沉粮”当突破口。', isKey: true },
        { title: '金銮殿对账', beat: '户部侍郎嚣张反咬沈知衡诬告，沈知衡哗啦一声拨响算盘，逼得满朝沉默、侍郎当场失态。', isKey: true },
        { title: '右相的棋盘', beat: '裴慎之不但不怒反而温和赏识提拔沈知衡，顺口一句敲打让人脊背生寒。', isKey: false },
        { title: '少一颗珠的算盘', beat: '沈知衡夜擦恩师遗物，意外旋出算盘轴心内藏的微型铜钥。', isKey: false },
        { title: '漕帮第一份暗账', beat: '顺藤摸瓜潜入京郊货栈，在账房夹层摸出通往江南的私盐暗簿。', isKey: false },
      ],
    },
    firstChapterProposals: [
      {
        angle: 'desire',
        pitch: '沈知衡在发霉的旧库里用新式记账法强行重排烂账，硬生生撬出“东篱”暗印，迎面撞上右相府送来的第一碗毒汤试探',
        cliches: [{ text: '反派大吼“大胆刁民拖出去砍了”', why: '太脸谱不够权谋' }],
        contract: {
          title: '三两七钱的暗印',
          summary: '雨夜架阁库，沈知衡重算三年前北境军饷旧账，发现三两七钱诡异损耗与遇光显形的“东篱”暗印。几乎同时，门外送来一碗右相府赏赐的热参汤。',
          change: '锁定黑水关假账核心线索并进入权贵视线',
          price: '被户部侍郎与暗探悄然盯上，退路彻底断绝',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '户部架阁库', characters: [{ entity: 'E1', as: '' }], goal: '核清恩师当年拼死保住的旧页', conflict: '纸页残缺且有人故意篡改总数', turn: '靠复式记账挑出三两尾差并照出“东篱”印', directives: ['突出算盘声与冷雨夜氛围'], targetChars: 1600 },
            { idx: 2, pov: { entity: 'E1', as: '' }, location: '户部架阁库', characters: [{ entity: 'E1', as: '' }], goal: '不动声色藏好证据应付夜访', conflict: '右相府管事笑吟吟送参汤试探虚实', turn: '沈知衡淡定接下却顺手倒进炭盆试出异味', directives: ['权谋对话留白克制，余味悠长'], targetChars: 1400 },
          ],
          hook: { type: 'reveal', text: '门外雨声未停，一柄带着冷气的铁牌轻敲窗棂——“都察院魏青霜，想借你的账一用。”' },
          payoffs: ['reveal'],
          threads: [{ thread: 'F1', action: 'plant', how: '只现出“东篱”二字暗印，不指明是谁' }],
          entities: ['E1', 'E3', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: ['绝对不要提前点破裴慎之就是东篱先生'],
          authorNotes: '一页就能把顶级权谋剧味拉满。',
        },
      },
      {
        angle: 'cost',
        pitch: '为保住唯一一份带血骑缝印原页，沈知衡忍痛焚毁整个架阁库偏房脱身，从此背上私毁官档的死罪嫌疑',
        cliches: [{ text: '主角凭空武力屠尽杀手', why: '违背文臣设定' }],
        contract: {
          title: '火烧残页',
          summary: '黑衣人夜闯架阁库灭口，沈知衡机警反锁门扉点燃废纸脱身，怀揣原页冲入暴雨。',
          change: '彻底走向台前展开生死逃亡与反击',
          price: '被通缉盘查，手掌灼伤',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '户部架阁库', characters: [{ entity: 'E1', as: '' }], goal: '保住旧册原页活命逃出', conflict: '对手封死出口搜捕', turn: '借火制造混乱甩开追兵', directives: ['高压紧张感'], targetChars: 2400 },
          ],
          hook: { type: 'interrupted_action', text: '死胡同尽头，一顶黑呢小轿缓缓停下，掀帘的是女御史魏青霜。' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '火光中隐约照见东篱暗印' }],
          entities: ['E1', 'E3', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '强动作逃生开局。',
        },
      },
      {
        angle: 'information_gap',
        pitch: '朝堂对质现场，沈知衡不直接揭露大案，反而拿“六月大旱运粮翻船”的笑话当众噎死户部侍郎',
        cliches: [{ text: '空口白牙讲大道理', why: '乏力' }],
        contract: {
          title: '请大人把雨请出来',
          summary: '朝议小会上侍郎企图强压亏空，沈知衡当着百官用几笔小学生都能听懂的晴雨时间差掀翻对方。',
          change: '小吏一战成名，震惊御史台与内阁',
          price: '正式站上风口浪尖，成为各方势力的靶子',
          scenes: [
            { idx: 1, pov: { entity: 'E1', as: '' }, location: '户部公堂', characters: [{ entity: 'E1', as: '' }], goal: '当众撕开假账保护自己不被灭口', conflict: '官阶相差悬殊', turn: '一句“请把去年六月的暴雨请出来”绝杀全场', directives: ['台词掷地有声，极具爽感'], targetChars: 2400 },
          ],
          hook: { type: 'reveal', text: '散朝后，向来高高在上的右相府管事拦住了去路：“相爷请您喝茶。”' },
          payoffs: ['victory'],
          threads: [{ thread: 'F1', action: 'plant', how: '账册角落盖着半个神秘字迹' }],
          entities: ['E1', 'E4'],
          newEntities: [],
          expectedChanges: [],
          reveals: [],
          forbidden: [],
          authorNotes: '一出场就是高能辩论打脸。',
        },
      },
    ],
    sampleDraft: {
      variants: [
        [
          '秋雨砸在户部架阁库的破窗纸上，发出密不透风的沙沙声。',
          '沈知衡把油灯挑暗了半分，袖口搭着一把磨得发亮的紫檀算盘。旁人核对三年前那笔北境八十万石军粮账，只要看着尾数归零就急着盖章下班——他却拆成收支双栏一笔一笔重算了一整夜。',
          '“啪”地一声，最后一颗算盘珠归位。账面上平平整整多出了一笔荒唐的损耗：三两七钱碎银。',
          '八十万石军粮里，三两银子连根牛毛都算不上。可沈知衡心里清楚，恩师当年被定成诬告斩首前，唯一拼死撕下来塞进他怀里的，正是这页带着水渍的黄绫旧册。',
          '沈知衡心里不禁泛起一阵难以言喻的复杂心绪，深吸一口气，缓缓将这页残纸举向摇曳的灯芯斜照过去。',
          '薄薄的宣纸透光处，赫然浮出半枚只有私盐漕帮才会暗中留底的朱砂暗印——篆体刻着两个极细的小字：“东篱”。',
          '就在这一瞬，廊外石板上响起不紧不慢的脚步声。一盏挂着右相府徽记的素灯停在了木门外。',
          '老管事笑吟吟推门进来，将一只青花瓷盅稳稳放在案角：“沈大人辛苦。右相听说您还在替公家核陈年旧账，特意吩咐小人送碗热参汤，问您今晚可还需要添油？”',
          '沈知衡手指轻轻一压，不动声色地把黄绫旧册垫在了那叠待烧的废稿底下，起身微笑行礼：“劳相爷挂念，都是分内琐事，算盘珠子拨乱了，正在归位。”',
          '管事目光在算盘上轻轻停了一瞬，笑得越发和蔼：“归位便好，可别拨过头了。”',
          '待素灯彻底隐入雨幕，沈知衡缓缓直起身，把那碗滚烫参汤倒进了窗边的青砖缝里。几乎同时，窗棂外传来“笃”地一声轻叩，一道清冷的女声穿透雨帘：“都察院魏青霜。沈司务，刚才那页账，我想借你一用。”',
        ].join('\n'),
        [
          '“去年六月连旱四十日，大人报的账上却写着粮船遇暴雨翻了六万斤米——小的想问，这雨是您自己请来的？”',
          '雨夜架阁库里，沈知衡对着那页黄绫旧账冷笑了一声，算盘珠啪嗒作响。八十万石北境军粮的账面看着滴水不漏，唯独少掉了区区三两七钱银子。',
          '他把纸页凑近灯芯斜照，背面暗水印缓缓显形——一枚从未见过的暗朱小印，刻着“东篱”二字。',
          '门外忽有灯火停住。右相府老管事笑眯眯端来一碗参汤：“相爷问大人，旧账可核明白了？”',
          '沈知衡笑着谢过送走了人，转头便把热汤泼进雨沟。窗外暗影一闪，女御史魏青霜轻叩木窗：“这笔账我兄长用命垫了一半，剩下的一半，算我一个。”',
        ].join('\n'),
      ],
      findings: [
        {
          checkId: 'C05',
          category: '高频套话',
          severity: 'warning',
          message: '“心里不禁泛起一阵难以言喻的复杂心绪”偏空洞，换成按住恩师旧纸的细腻触感更有历史权谋质感。',
          quote: '沈知衡心里不禁泛起一阵难以言喻的复杂心绪，深吸一口气，缓缓将这页残纸举向摇曳的灯芯斜照过去。',
          para: 5,
          evidence: [],
          suggestion: '用旧纸毛边摩挲指腹等克制动作代替心理总结。',
          fixOptions: [
            {
              text: '沈知衡指腹缓缓摩挲过那道干透发硬的旧水渍，深吸一口冷气，将残纸稳稳举向摇曳的灯芯斜照过去。',
              note: '沉稳剧感版（推荐）',
            },
            {
              text: '沈知衡目光在纸角微微一沉，没再多停一息，直接捏起残页凑向昏黄的油灯背面。',
              note: '果决利落版',
            },
          ],
        },
        {
          checkId: 'C08',
          category: '细节伏笔呼应',
          severity: 'info',
          message: '把热参汤倒进砖缝后，建议补一笔极其轻微的异样（如微弱苦杏仁味），给读者埋下更扎实的“试探警告”感。',
          quote: '待素灯彻底隐入雨幕，沈知衡缓缓直起身，把那碗滚烫参汤倒进了窗边的青砖缝里。',
          para: 11,
          evidence: [],
          suggestion: '补一笔茶汤气味或泥缝微响，提升紧张余韵。',
          fixOptions: [
            {
              text: '待素灯彻底隐入雨幕，沈知衡缓缓直起身，把那碗滚烫参汤倒进窗边砖缝，微弱的苦杏仁气味在冷雨里散开了一瞬。',
              note: '暗藏杀机版（推荐）',
            },
            {
              text: '待素灯彻底隐入雨幕，沈知衡缓缓直起身，将那碗热参汤稳稳泼进廊外泥沟里——汤水入土，竟激起一缕极其细小的青白沫子。',
              note: '悬疑余韵版',
            },
          ],
        },
      ],
      facts: {
        events: [
          { kind: 'event', summary: '沈知衡用双栏复式记账重算黑水关旧册，查出三两七钱诡异尾差', evidence_quote: '账面上平平整整多出了一笔荒唐的损耗：三两七钱碎银。', evidence_para: 3, risk: 'low' },
          { kind: 'knowledge', summary: '沈知衡斜照残纸发现暗朱印“东篱”', evidence_quote: '篆体刻着两个极细的小字：“东篱”。', evidence_para: 6, risk: 'high' },
          { kind: 'event', summary: '右相府管事深夜送参汤敲打试探，沈知衡冷静掩饰并倒掉参汤', evidence_quote: '右相听说您还在替公家核陈年旧账，特意吩咐小人送碗热参汤', evidence_para: 8, risk: 'medium' },
          { kind: 'thread', summary: '女御史魏青霜深夜叩窗表明愿联手查账', evidence_quote: '都察院魏青霜。沈司务，刚才那页账，我想借你一用。', evidence_para: 11, risk: 'high' },
        ],
        newEntities: [
          { name: '东篱暗印', type: 'item', description: '遇光显形于黄绫旧册纸背的朱砂篆体暗印。' },
          { name: '右相府老管事', type: 'character', description: '深夜奉命送来参汤试探沈知衡虚实的笑面老管事。' },
        ],
      },
    },
  },
];

/**
 * 为任意赛道与书名返回一套 100% 专属、高水准、绝不串戏的精选灵感包。
 */
export function resolveSparkPack(genre?: string, title?: string): TrackSparkPack {
  const g = (genre ?? '').trim();
  const base = TRACK_SPARKS[0]!;
  const matched =
    TRACK_SPARKS.find(
      (t) => g && (t.label === g || t.label.includes(g) || g.includes(t.label.slice(0, 2))),
    ) ?? base;
  if (title?.trim() && title.trim() !== '未命名小说' && !title.trim().endsWith('新作')) {
    const clean = title.trim();
    return {
      ...matched,
      concepts: matched.concepts.map((c, idx) => (idx === 0 ? { ...c, title: clean } : c)),
    };
  }
  return matched;
}
