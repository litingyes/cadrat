import type { BlockNode, Diagnostic, DiagnosticQuickFix } from '@cadrat/core';
import type { ShadowAnalysisResult, ShadowProjector, StateDiffProposal } from './types.js';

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

const STRENUOUS_ACTION_FIXES: Record<string, DiagnosticQuickFix> = {
  跃起挥剑: {
    label: '改为带伤格挡',
    replacement: '强忍左肩剧痛，侧身格挡',
    reason: '符合林渊左肩暗伤设定',
  },
  翻墙疾驰: {
    label: '改为低身绕行',
    replacement: '贴着墙根快步绕行',
    reason: '符合林渊左肩暗伤设定',
  },
  双手拉弓: {
    label: '改为单手扣弦',
    replacement: '单手扣紧箭弦',
    reason: '符合林渊左肩暗伤设定',
  },
};

const ANTI_SLOP_FIXES: Record<string, DiagnosticQuickFix> = {
  嘴角微微上扬: {
    label: '改为具体神态',
    replacement: '唇线轻轻一动',
    reason: '去模板化表达',
  },
  眼中闪过一丝: {
    label: '改为具体眼神',
    replacement: '目光骤然收紧，透出',
    reason: '去模板化表达',
  },
  心中愈发警惕: {
    label: '改为感官细节',
    replacement: '指节悄然扣紧刀柄',
    reason: '去模板化表达',
  },
};

const SECRET_PATTERN = '顾沉舟的密令';
const FORESHADOWING_SCAR = '铁匣上的北境短刃斜痕';
const FORESHADOWING_RESOLVE_PHRASES = ['查明斜痕来历', '北境短刃斜痕的真相'];
const JADE_POSSESSION_PHRASES = ['林渊掏出青玉佩', '林渊摩挲着青玉佩'];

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

        if (
          state.foreshadowings.includes(FORESHADOWING_SCAR) &&
          FORESHADOWING_RESOLVE_PHRASES.some((phrase) => text.includes(phrase))
        ) {
          const evidence = FORESHADOWING_RESOLVE_PHRASES.find((phrase) => text.includes(phrase))!;
          stateDiffs.push({
            id: `diff-foreshadowing-scar-${block.id}`,
            entityType: 'foreshadowing',
            entityId: 'iron-box-scar',
            field: 'foreshadowings',
            before: [...state.foreshadowings],
            after: state.foreshadowings.filter((f) => f !== FORESHADOWING_SCAR),
            sourceBlockId: block.id,
            evidence,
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

          for (const [action, quickFix] of Object.entries(STRENUOUS_ACTION_FIXES)) {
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
                quickFix,
              });
            }
          }
        }

        // Item ownership contradiction check
        if (jade && jade.owner !== '林渊') {
          for (const phrase of JADE_POSSESSION_PHRASES) {
            const idx = text.indexOf(phrase);
            if (idx !== -1) {
              diagnostics.push({
                id: `diag-jade-owner-${block.id}-${idx}`,
                blockId: block.id,
                start: idx,
                end: idx + phrase.length,
                severity: 'error',
                ruleId: 'fiction/item-owner-contradiction',
                message: `防吃书冲突：设定中「${jade.name}」当前归属「${jade.owner}」，不能写「${phrase}」。`,
                source: 'fiction-bible',
                quickFix: {
                  label: '改为发现玉佩不在身侧',
                  replacement: `林渊摸向空荡荡的腰间，想起青玉佩已交由${jade.owner}保管`,
                  reason: '与道具归属图谱保持一致',
                },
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
              quickFix: {
                label: '改为已知线索',
                replacement: '城南暗桩失联的消息',
                reason: '林渊当前时间点尚未得知顾沉舟的密令',
              },
            });
          }
        }

        // Anti-slop cliché linter
        for (const [phrase, quickFix] of Object.entries(ANTI_SLOP_FIXES)) {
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
              quickFix,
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
      } else if (
        diff.entityType === 'foreshadowing' &&
        diff.field === 'foreshadowings' &&
        Array.isArray(diff.after)
      ) {
        next.foreshadowings = diff.after.map(String);
      }
      return next;
    },
  };
}
