export interface SampleBlockSeed {
  type: 'heading' | 'paragraph';
  text: string;
}

export const PROBE1_SEED_BLOCKS: SampleBlockSeed[] = [
  { type: 'heading', text: '第三十七章 残碑与青玉佩' },
  { type: 'paragraph', text: '雨丝斜织在青石巷尽头，林渊按住左肩尚未愈合的暗伤，缓步踏上庙前的石阶。' },
  { type: 'paragraph', text: '袖中那枚青玉佩微微发烫，玉纹深处隐约浮现出一道极细的赤线。' },
  { type: 'paragraph', text: '“你来晚了半刻。”苏晚照背对着破败的香案，声音冷得像井水，“城南的暗桩刚传来消息。”' },
  { type: 'paragraph', text: '林渊没有立刻答话，目光越过她肩头，落在供桌下那只沾满泥灰的铁匣上。' },
  { type: 'paragraph', text: '铁匣的铜锁已经被人动过，锁眼旁留着一道极浅的斜痕——那是北境短刃独有的印记。' },
  { type: 'paragraph', text: '“顾沉舟还在城里。”林渊低声道，指节因用力而泛白，“他根本没去渡口。”' },
  { type: 'paragraph', text: '窗外忽有一声闷雷滚过，庙门被风猛然撞开，残灯在穿堂风里剧烈摇晃。' },
];

export const PROBE4_SEED_BLOCKS: SampleBlockSeed[] = [
  { type: 'heading', text: '第十二章 夜渡白沙矶' },
  { type: 'paragraph', text: '渡口雾气极重，林渊把青玉佩贴身收好，确认袖袋里的密信仍在。' },
  { type: 'paragraph', text: '船夫低头理着湿漉漉的缆绳，忽然开口说道，今夜官道封锁得比往常更早。' },
  { type: 'paragraph', text: '岸边灯火一明一灭，林渊想起三日前师傅留下的那句叮嘱，心中愈发警惕。' },
  { type: 'paragraph', text: '就在踏上跳板的一瞬，左侧芦苇荡里响起了极轻的弦绷声。' },
];

export const VERBOSE_SAMPLE_HTML = PROBE4_SEED_BLOCKS.map((b, i) => {
  const tag = b.type === 'heading' ? 'h2' : 'p';
  return `<div class="cadrat-block-wrapper" data-block-index="${i}" style="margin: 0px 0px 12px 0px; padding: 6px 10px; line-height: 1.75; font-family: 'PingFang SC', 'Microsoft YaHei', sans-serif; color: rgb(28, 36, 48);"><${tag} class="cadrat-block-node cadrat-editable" data-node-type="${b.type}" style="font-size: ${b.type === 'heading' ? '22px' : '16px'}; font-weight: ${b.type === 'heading' ? '700' : '400'}; letter-spacing: 0.01em; margin: 0px;"><span class="cadrat-text-run" data-mark-provenance="human" style="background-color: transparent; text-decoration: none;">${b.text}</span></${tag}></div>`;
}).join('\n');

const STRESS_SENTENCES = [
  '夜色如墨，林渊立在断桥边，手中青玉佩透出一缕微弱凉意，远处的巡夜灯笼在风里摇摆不定。',
  '苏晚照翻开残破的账册，指尖停留在三年前那行被朱砂划去的日期上，眉头微微蹙起。',
  '城北暗巷里传来两声急促的竹梆，随即又沉入雨幕之中，仿佛从未有人经过。',
  '石室内的烛火被气流吹得斜倒，石壁上刻着的古老纹路在阴影里忽明忽暗。',
  '顾沉舟将短刃收入革鞘，冷冷扫了一眼地面残留的泥印，转身没入浓雾。',
  '茶楼二层人声鼎沸，说书人醒木一拍，正讲到十年前白沙矶那场无人生还的大火。',
  '信使抖落斗篷上的雨水，从夹层里抽出一卷火漆未拆的羊皮纸，双手递过案几。',
  '林渊试着运起内息，左肩那处暗伤却猛然抽痛，令他不得不扶住廊柱稍作喘息。',
  'The pale lantern swayed above the ferry pier as ripples erased the footprints along the wet slate.',
  'A narrow silver crack ran across the jade seal, catching the cold gleam of dawn behind the ridge.',
];

export function generateStressBlocks(count = 1000): string[] {
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    const s1 = STRESS_SENTENCES[i % STRESS_SENTENCES.length]!;
    const s2 = STRESS_SENTENCES[(i * 3 + 1) % STRESS_SENTENCES.length]!;
    result.push(`[${String(i + 1).padStart(4, '0')}] ${s1}${s2}`);
  }
  return result;
}
