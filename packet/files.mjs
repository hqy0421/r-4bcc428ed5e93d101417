import { requireDesign, groupsOf } from '../design/model.mjs';
import { actionLabel, applyMove, resolveGroupDirection } from '../rules/moves.mjs';
import { directions } from '../design/model.mjs';

export function writeDesign(design) {
  return JSON.stringify(requireDesign(design), null, 2) + '\n';
}

export function readDesign(raw) {
  return requireDesign(JSON.parse(raw));
}

// 工序入参兼容三种写法：接合 ID 字符串（旧调用）、{ joint, kind? }、
// { group, kind? }，以及校核器路径里的 { type: 'group', id } 描述符。
export function normalizeAction(ref, kind = 'insert') {
  if (typeof ref === 'string') return { joint: ref, kind };
  if (ref?.group) return { group: ref.group, kind: ref.kind ?? kind };
  if (ref?.type === 'group' && ref.id) return { group: ref.id, kind: ref.kind ?? kind };
  if (ref?.joint) return { joint: ref.joint, kind: ref.kind ?? kind };
  throw new Error('无法识别的工序动作');
}

export function replay(design, actions, start = new Set()) {
  let installed = new Set(start);
  const steps = [];
  for (const [index, rawAction] of actions.entries()) {
    const action = normalizeAction(rawAction);
    const result = applyMove(design, installed, action);
    if (!result.ok) {
      const ref = action.group ?? action.joint;
      throw new Error('工序第 ' + (index + 1) + ' 步无法执行（' + ref + '）');
    }
    installed = result.installed;
    const step = {
      kind: action.kind,
      direction: result.direction,
      installed: [...installed].sort(),
    };
    if (action.group) {
      const group = groupsOf(design).find(item => item.id === action.group);
      step.group = action.group;
      step.joints = group ? [...group.joints] : [];
    } else {
      step.joint = action.joint;
    }
    steps.push(step);
  }
  return { installed, steps };
}

export function instructionPacket(design, assembly) {
  requireDesign(design);
  if (!design.joints.length) throw new Error('请先添加一道接合');
  const insertActions = assembly.map(ref => normalizeAction(ref, 'insert'));
  const up = replay(design, insertActions);
  if (up.installed.size !== design.joints.length) throw new Error('安装工序未完成全部接合');
  const removeActions = insertActions.toReversed().map(action => ({ ...action, kind: 'remove' }));
  const down = replay(design, removeActions, up.installed);
  if (down.installed.size) throw new Error('拆离工序未回到散件');

  const list = steps => steps.map((step, i) => {
    const code = step.group ? '[组 ' + step.group + ']' : '[' + step.joint + ']';
    return (i + 1) + '. ' + code + ' ' + actionLabel(design, step) +
      '。操作后已接合：' + (step.installed.join('、') || '无') + '。';
  });

  const groupRoster = groupsOf(design).flatMap(group => {
    const { shared, direction } = resolveGroupDirection(design, group, false);
    const members = group.joints.map(id => {
      const joint = design.joints.find(item => item.id === id);
      return id + ' ' + (joint?.name ?? '?');
    }).join('、');
    const rule = shared
      ? '共同推入方向 ' + directions[direction].label + '，两端同一步装或拆'
      : '两端无共同推入方向，整组不可操作';
    return ['接合组 ' + group.id + ' ' + group.name + '：' + members + '；' + rule + '。'];
  });

  return {
    assembly: up.steps,
    teardown: down.steps,
    text: [
      design.name + ' / 榫接工序', '', '构件',
      ...design.parts.map(p => p.id + '  ' + p.name),
      ...(groupRoster.length ? ['', '成对接合（按整组记步）', ...groupRoster] : []),
      '', '安装（从散件开始）', ...list(up.steps),
      '', '拆离（从全部装好开始）', ...list(down.steps), '',
    ].join('\n'),
  };
}
