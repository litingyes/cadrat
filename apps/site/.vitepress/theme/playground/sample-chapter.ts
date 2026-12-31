import type { CadratStore } from '@cadrat/core';

export function seedDefaultChapter(store: CadratStore): void {
  store.createBlock('第三十七章 残碑与青玉佩', {
    type: 'heading',
    attrs: { level: 1 },
    commit: false,
  });
  store.createBlock('第一幕 雨夜古庙', {
    type: 'heading',
    attrs: { level: 2 },
    commit: false,
  });

  const p1 = '雨丝斜织在青石巷尽头，林渊按住左肩暗伤，袖中青玉佩微微发烫。';
  const b1 = store.createBlock(p1, { commit: false });
  store.setMark(b1, p1.indexOf('林渊'), p1.indexOf('林渊') + 2, 'entity', 'char:linyuan', false);
  store.setMark(b1, p1.indexOf('青玉佩'), p1.indexOf('青玉佩') + 3, 'entity', 'prop:jade', false);

  store.createBlock('注意：林渊左肩暗伤需在第 40 章前持续限制右手发力。', {
    type: 'callout',
    attrs: { tone: 'info' },
    commit: false,
  });

  store.createBlock('雨夜试探：苏晚照点破城南暗桩失联，林渊察觉铁匣铜锁有北境短刃斜痕。', {
    type: 'scene-beat',
    attrs: { beatId: 'beat-37-1', expanded: false },
    commit: false,
  });

  store.createBlock('若林渊此刻强行跃起挥剑，甚至提起顾沉舟的密令，将同时触发伤势与知识边界防吃书红线。', {
    type: 'paragraph',
    commit: false,
  });

  store.commit('seed-workbench');
}

export function seedChapter38(store: CadratStore): void {
  store.createBlock('第三十八章 城南暗桩', {
    type: 'heading',
    attrs: { level: 1 },
    commit: false,
  });
  store.createBlock('第二幕 密室对质', {
    type: 'heading',
    attrs: { level: 2 },
    commit: false,
  });

  const p1 = '城南酒肆熄了最后一盏灯，林渊掏出青玉佩，准备换取北境密档。';
  const b1 = store.createBlock(p1, { commit: false });
  store.setMark(b1, p1.indexOf('林渊'), p1.indexOf('林渊') + 2, 'entity', 'char:linyuan', false);
  store.setMark(b1, p1.indexOf('青玉佩'), p1.indexOf('青玉佩') + 3, 'entity', 'prop:jade', false);

  store.createBlock('苏晚照推开后窗，冷风卷入半截熄灭的线香。', {
    type: 'paragraph',
    commit: false,
  });

  store.createBlock('若林渊此刻跃起挥剑，仍会牵动未愈的左肩暗伤。', {
    type: 'paragraph',
    commit: false,
  });

  store.commit('seed-ch38');
}

const NOVEL_SENTENCES = [
  '夜色沉得像砚池底的宿墨，灯笼在湿润的屋檐下晃出昏黄光晕。',
  '林渊将呼吸放得极轻，指腹摩挲着腰间冰凉的玉佩边缘，听着檐水一滴一滴砸入青石凹槽。',
  '苏晚照翻过半页潮湿的密档，声音不大，却足以让空旷的偏殿生出一阵冷意。',
  '远处更鼓三响，城南暗巷的犬吠忽然止歇，仿佛整条街都被一层厚雾吞没。',
  '供桌下的铁匣静静躺在积灰里，铜锁旁那道极浅的斜痕在残烛映照下格外刺目。',
];

export function generateLongNovelBlocks(count = 1500): { type: 'heading' | 'paragraph'; level?: 2; text: string }[] {
  const out: { type: 'heading' | 'paragraph'; level?: 2; text: string }[] = [];
  for (let i = 0; i < count; i++) {
    if (i % 60 === 0) {
      out.push({ type: 'heading', level: 2, text: `第 ${Math.floor(i / 60) + 1} 节 章节压测分段` });
    } else {
      const s1 = NOVEL_SENTENCES[i % NOVEL_SENTENCES.length]!;
      const s2 = NOVEL_SENTENCES[(i * 2 + 1) % NOVEL_SENTENCES.length]!;
      out.push({ type: 'paragraph', text: `[${String(i + 1).padStart(4, '0')}] ${s1}${s2}` });
    }
  }
  return out;
}
