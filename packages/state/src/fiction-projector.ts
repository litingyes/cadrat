import type { BlockNode, Diagnostic } from '@cadrat/core';
import type { ShadowAnalysisResult, ShadowProjector, StateDiffProposal } from './types';

export interface CharacterBibleEntry {
  name: string;
  status: 'healthy' | 'injured' | 'incapacitated';
  injuries: string[];
  knownSecrets: string[];
}

export interface ItemBibleEntry {
  name: string;
  owner: string;
}

export interface FictionBible {
  characters: Record<string, CharacterBibleEntry>;
  items: Record<string, ItemBibleEntry>;
  foreshadowings: string[];
}

export function createDefaultFictionBible(): FictionBible {
  return {
    characters: {
      linyuan: {
        name: '林渊',
        status: 'injured',
        injuries: ['左肩暗伤'],
        knownSecrets: ['白沙矶夜渡有暗桩'],
      },
      suwanzhao: {
        name: '苏晚照',
        status: 'healthy',
        injuries: [],
        knownSecrets: ['城南暗桩失联'],
      },
    },
    items: {
      jade: {
        name: '青玉佩',
        owner: '林渊',
      },
    },
    foreshadowings: ['铁匣上的北境短刃斜痕'],
  };
}

function cloneBible(bible: FictionBible): FictionBible {
  return {
    characters: Object.fromEntries(
      Object.entries(bible.characters).map(([k, v]) => [
        k,
        {
          ...v,
          injuries: [...v.injuries],
          knownSecrets: [...v.knownSecrets],
        },
      ]),
    ),
    items: Object.fromEntries(Object.entries(bible.items).map(([k, v]) => [k, { ...v }])),
    foreshadowings: [...bible.foreshadowings],
  };
}

const STRENUOUS_ACTIONS = ['跃起挥剑', '翻墙疾驰', '双手拉弓'];
const ANTI_SLOP_CLICHES = ['嘴角微微上扬', '眼中闪过一丝', '心中愈发警惕'];
const SECRET_PATTERN = '顾沉舟的密令';

export function createFictionContinuityProjector(
  initialBible?: FictionBible,
): ShadowProjector<FictionBible> {
  return {
    id: 'fiction-continuity-v1',
    initialState: () => cloneBible(initialBible ?? createDefaultFictionBible()),

    analyze(blocks: BlockNode[], state: FictionBible): ShadowAnalysisResult {
      const diagnostics: Diagnostic[] = [];
      const stateDiffs: StateDiffProposal[] = [];
      const linyuan = state.characters.linyuan;
      const jade = state.items.jade;

      for (const block of blocks) {
        const text = block.text;
        if (text.length === 0) continue;

        // --- Forward extraction (Doc -> State Diff Proposals) ---
        if (linyuan && linyuan.status === 'injured') {
          const healedPhrase = text.includes('暗伤终于痊愈')
            ? '暗伤终于痊愈'
            : text.includes('左肩伤势痊愈')
              ? '左肩伤势痊愈'
              : null;
          if (healedPhrase) {
            stateDiffs.push({
              id: `diff-heal-linyuan-${block.id}`,
              entityType: 'character',
              entityId: 'linyuan',
              field: 'status',
              before: 'injured (左肩暗伤)',
              after: 'healthy',
              sourceBlockId: block.id,
              evidence: healedPhrase,
              status: 'pending',
            });
          }
        }

        if (jade && jade.owner !== '苏晚照' && text.includes('将青玉佩交给了苏晚照')) {
          stateDiffs.push({
            id: `diff-jade-owner-${block.id}`,
            entityType: 'item',
            entityId: 'jade',
            field: 'owner',
            before: jade.owner,
            after: '苏晚照',
            sourceBlockId: block.id,
            evidence: '将青玉佩交给了苏晚照',
            status: 'pending',
          });
        }

        if (
          linyuan &&
          !linyuan.knownSecrets.includes(SECRET_PATTERN) &&
          text.includes(`得知了${SECRET_PATTERN}`)
        ) {
          stateDiffs.push({
            id: `diff-secret-linyuan-${block.id}`,
            entityType: 'character',
            entityId: 'linyuan',
            field: 'knownSecrets',
            before: [...linyuan.knownSecrets],
            after: [...linyuan.knownSecrets, SECRET_PATTERN],
            sourceBlockId: block.id,
            evidence: `得知了${SECRET_PATTERN}`,
            status: 'pending',
          });
        }

        // --- Reverse checks (State -> Doc Diagnostics) ---
        if (linyuan && linyuan.status === 'injured' && linyuan.injuries.length > 0) {
          const remindIdx = text.indexOf('暗伤');
          if (remindIdx !== -1 && !text.includes('暗伤终于痊愈')) {
            diagnostics.push({
              id: `diag-injury-remind-${block.id}-${remindIdx}`,
              blockId: block.id,
              start: remindIdx,
              end: remindIdx + 2,
              severity: 'warning',
              ruleId: 'fiction/injury-reminder',
              message: `连续性提醒：${linyuan.name}当前仍有「${linyuan.injuries.join('、')}」，描写动作戏需留意受限。`,
              source: 'fiction-bible',
            });
          }

          for (const action of STRENUOUS_ACTIONS) {
            const idx = text.indexOf(action);
            if (idx !== -1) {
              diagnostics.push({
                id: `diag-injury-err-${block.id}-${idx}`,
                blockId: block.id,
                start: idx,
                end: idx + action.length,
                severity: 'error',
                ruleId: 'fiction/injury-contradiction',
                message: `防吃书冲突：设定中${linyuan.name}「${linyuan.injuries.join('、')}」未愈，不能直接「${action}」。`,
                source: 'fiction-bible',
              });
            }
          }
        }

        // Knowledge boundary check: skip the learning sentence itself.
        if (linyuan && !linyuan.knownSecrets.includes(SECRET_PATTERN)) {
          const sIdx = text.indexOf(SECRET_PATTERN);
          if (sIdx !== -1 && !text.includes(`得知了${SECRET_PATTERN}`)) {
            diagnostics.push({
              id: `diag-secret-${block.id}-${sIdx}`,
              blockId: block.id,
              start: sIdx,
              end: sIdx + SECRET_PATTERN.length,
              severity: 'error',
              ruleId: 'fiction/knowledge-leak',
              message: `知识边界越界：${linyuan.name}在当前时间点尚未得知「${SECRET_PATTERN}」。`,
              source: 'fiction-bible',
            });
          }
        }

        // Anti-slop cliché linter
        for (const phrase of ANTI_SLOP_CLICHES) {
          const idx = text.indexOf(phrase);
          if (idx !== -1) {
            diagnostics.push({
              id: `diag-slop-${block.id}-${idx}`,
              blockId: block.id,
              start: idx,
              end: idx + phrase.length,
              severity: 'warning',
              ruleId: 'fiction/anti-slop',
              message: `去模板化建议：高频套话「${phrase}」，建议改为具体动作或感官细节。`,
              source: 'style-linter',
            });
          }
        }
      }

      return { diagnostics, stateDiffs };
    },

    applyDiff(state: FictionBible, diff: StateDiffProposal): FictionBible {
      const next = cloneBible(state);
      if (diff.entityType === 'character') {
        const ch = next.characters[diff.entityId];
        if (!ch) return next;
        if (diff.field === 'status' && diff.after === 'healthy') {
          ch.status = 'healthy';
          ch.injuries = [];
        } else if (diff.field === 'knownSecrets' && Array.isArray(diff.after)) {
          ch.knownSecrets = diff.after.map(String);
        }
      } else if (diff.entityType === 'item') {
        const item = next.items[diff.entityId];
        if (item && diff.field === 'owner' && typeof diff.after === 'string') {
          item.owner = diff.after;
        }
      }
      return next;
    },
  };
}
