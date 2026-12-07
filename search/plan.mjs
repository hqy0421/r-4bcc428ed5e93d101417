import { atomicOperations, inspectGroup, inspectMove } from '../rules/moves.mjs';
import { groupsOf } from '../design/model.mjs';

// 全局校核：在“只推入、每步是一个原子动作”的模型下，从给定已接合集合
// 出发寻找通往全部接合的路线。原子动作可以是单道接合，也可以是一整组成对
// 接合（两道同时到位）。位掩码仍按接合编号，每组一次占据两个位。
export function analyze(design, installed = new Set()) {
  const joints = design.joints;
  const groups = groupsOf(design);
  const bitById = new Map(joints.map(({ id }, i) => [id, 1 << i]));
  const toMask = ids => [...ids].reduce((mask, id) => mask | (bitById.get(id) ?? 0), 0);
  const start = toMask([...installed].filter(id => bitById.has(id)));
  const goal = (1 << joints.length) - 1;

  const ops = atomicOperations(design).map(op => {
    if (op.type === 'joint') {
      const joint = joints.find(item => item.id === op.joint.id);
      return {
        ref: { kind: 'joint', joint: op.joint.id },
        bits: bitById.get(op.joint.id),
        requires: toMask(joint.requires),
        blocks: toMask(joint.blocks),
        operable: true,
      };
    }
    const group = op.group;
    const members = group.joints.map(id => joints.find(item => item.id === id));
    const memberIds = new Set(group.joints);
    const sharedDirection = members[0] && members.every(joint => joint && joint.direction === members[0].direction)
      ? members[0].direction
      : null;
    return {
      ref: { kind: 'group', group: group.id },
      bits: group.joints.reduce((mask, id) => mask | (bitById.get(id) ?? 0), 0),
      // 组内引用随整组同一步满足，不进入掩码资格检查；组外引用按操作前状态。
      requires: toMask(members.flatMap(joint => (joint?.requires ?? []).filter(id => !memberIds.has(id)))),
      blocks: toMask(members.flatMap(joint => (joint?.blocks ?? []).filter(id => !memberIds.has(id)))),
      operable: sharedDirection !== null,
    };
  });

  const memo = new Map();

  // Reaching the same installed set removes any distinction between its
  // legal prefixes under the opening rules.
  function visit(mask) {
    if (mask === goal) return { solved: true, path: [] };
    if (memo.has(mask)) return memo.get(mask);
    let witness = [];
    for (const op of ops) {
      if (!eligible(mask, op)) continue;
      const next = visit(mask | op.bits);
      if (next.solved) {
        const result = { solved: true, path: [op.ref, ...next.path] };
        memo.set(mask, result);
        return result;
      }
      const deadEnd = [op.ref, ...next.path];
      if (deadEnd.length > witness.length) witness = deadEnd;
    }
    const result = { solved: false, path: witness };
    memo.set(mask, result);
    return result;
  }

  const result = visit(start);
  const actions = result.path.map(ref => ref.kind === 'joint'
    ? { kind: 'insert', joint: ref.joint }
    : { kind: 'insert', group: ref.group });

  // 无成组图纸保持历史返回形状：steps 是接合 ID 字符串数组，candidates
  // 逐项对应接合。含组图纸的 steps 与 actions 同为原子动作描述符。
  const legacySteps = groups.length === 0
    ? actions.map(action => action.joint)
    : actions;

  const candidates = ops.filter(op => eligible(start, op)).map(op => ({
    ...(op.ref.kind === 'joint' ? { joint: op.ref.joint } : { group: op.ref.group }),
    canFinish: visit(start | op.bits).solved,
  }));

  const endMask = result.path.reduce((mask, ref) => {
    const op = ops.find(item => refMatches(item.ref, ref));
    return mask | (op?.bits ?? 0);
  }, start);
  const endInstalled = new Set(joints.filter(joint => endMask & bitById.get(joint.id)).map(joint => joint.id));

  let blockedAtEnd = [];
  if (!result.solved) {
    for (const op of ops) {
      if ((endMask & op.bits) === op.bits) continue;
      const action = op.ref.kind === 'joint'
        ? { kind: 'insert', joint: op.ref.joint }
        : { kind: 'insert', group: op.ref.group };
      const check = op.ref.kind === 'joint'
        ? inspectMove(design, endInstalled, action)
        : inspectGroup(design, endInstalled, action);
      if (!check.obstacles.length) continue;
      blockedAtEnd.push(op.ref.kind === 'joint'
        ? { joint: op.ref.joint, obstacles: check.obstacles }
        : { group: op.ref.group, obstacles: check.obstacles });
    }
  }

  return {
    solved: result.solved,
    steps: legacySteps,
    actions,
    path: result.path,
    candidates,
    blockedAtEnd,
  };
}

function refMatches(ref, target) {
  return ref.kind === target.kind && (ref.joint === target.joint || ref.group === target.group);
}

function eligible(mask, op) {
  if (mask & op.bits) return false;
  if (!op.operable) return false;
  return (mask & op.requires) === op.requires && !(mask & op.blocks);
}
