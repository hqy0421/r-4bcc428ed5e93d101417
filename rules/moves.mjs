import { directions, groupForJoint, groupsOf } from '../design/model.mjs';

export function jointObstacles(joint, installedBeforeInsert) {
  return [
    ...joint.requires.filter(id => !installedBeforeInsert.has(id)).map(id => ({ kind: 'missing', id })),
    ...joint.blocks.filter(id => installedBeforeInsert.has(id)).map(id => ({ kind: 'blocked', id })),
  ];
}

// 一个原子动作要么是单道接合，要么是一整组成对接合。
export function actionKey(action) {
  return action.group ? 'group:' + action.group : action.joint;
}

// 成对组的共同推入方向：两道接合记录的推入方向必须相同。
// 拆出方向是各自推入方向的反向；推入方向一致时拆出方向自然也一致。
export function resolveGroupDirection(design, group, removing) {
  const members = group.joints.map(id => design.joints.find(joint => joint.id === id));
  const memberDirections = members.map(joint => joint?.direction ?? null);
  const shared = memberDirections[0] && memberDirections.every(dir => dir === memberDirections[0])
    ? memberDirections[0]
    : null;
  return {
    shared,
    memberDirections,
    direction: shared ? (removing ? directions[shared].opposite : shared) : null,
  };
}

function dedupeObstacles(obstacles) {
  const seen = new Set();
  const result = [];
  for (const obstacle of obstacles) {
    const key = obstacle.kind + '|' + (obstacle.id ?? '') + '|' + (obstacle.group ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(obstacle);
  }
  return result;
}

export function inspectMove(design, installed, operation) {
  const joint = design.joints.find(j => j.id === operation.joint);
  if (!joint || !['insert', 'remove'].includes(operation.kind)) {
    return { ok: false, obstacles: [{ kind: 'unknown', id: operation.joint }] };
  }
  const removing = operation.kind === 'remove';
  const direction = removing ? directions[joint.direction].opposite : joint.direction;

  // 成组接合只能随整组同一步装拆，单独操作成员一律拒绝。
  const group = groupForJoint(design, joint.id);
  if (group) {
    return { ok: false, direction, obstacles: [{ kind: 'grouped', id: joint.id, group: group.id }] };
  }

  if (installed.has(joint.id) !== removing) {
    return { ok: false, direction, obstacles: [{ kind: removing ? 'absent' : 'installed', id: joint.id }] };
  }

  // The opening is the same on both sides of a reversible transition.
  // Model the other joints in place with the moving joint excluded.
  const obstacles = jointObstacles(joint, installed);
  return { ok: obstacles.length === 0, direction, obstacles };
}

export function inspectGroup(design, installed, operation) {
  const group = groupsOf(design).find(item => item.id === operation.group);
  if (!group || !['insert', 'remove'].includes(operation.kind)) {
    return { ok: false, direction: null, obstacles: [{ kind: 'unknown', id: operation.group }] };
  }
  const removing = operation.kind === 'remove';
  const members = group.joints.map(id => design.joints.find(joint => joint.id === id));
  const { direction, shared, memberDirections } = resolveGroupDirection(design, group, removing);
  const obstacles = [];

  // 整组是一次原子切换：两端必须同处过渡的同一侧。
  for (let i = 0; i < group.joints.length; i++) {
    const joint = members[i];
    if (!joint) {
      obstacles.push({ kind: 'unknown', id: group.joints[i] });
      continue;
    }
    if (installed.has(joint.id) !== removing) {
      obstacles.push({ kind: removing ? 'absent' : 'installed', id: joint.id });
    }
  }

  // 两端没有共同推入方向时，整组不可操作。
  if (!shared) {
    obstacles.push({ kind: 'direction', group: group.id, directions: memberDirections });
  }

  // 组内引用（互为先决或互为挡路）都属于这一次原子切换，由整组同时
  // 装拆一并满足；只有组外的先决与挡路才按操作前状态检查。
  const memberIds = new Set(group.joints);
  for (const joint of members) {
    if (!joint) continue;
    for (const id of joint.requires ?? []) {
      if (memberIds.has(id)) continue;
      if (!installed.has(id)) obstacles.push({ kind: 'missing', id });
    }
    for (const id of joint.blocks ?? []) {
      if (memberIds.has(id)) continue;
      if (installed.has(id)) obstacles.push({ kind: 'blocked', id });
    }
  }

  const clean = dedupeObstacles(obstacles);
  return { ok: clean.length === 0, direction, obstacles: clean };
}

// 图纸上的原子操作顺序：未入组的接合各自一步；每个接合组在其
// 首个成员出现的位置作为一整步。
export function atomicOperations(design) {
  const ops = [];
  const emittedGroups = new Set();
  for (const joint of design.joints) {
    const group = groupForJoint(design, joint.id);
    if (group) {
      if (!emittedGroups.has(group.id)) {
        emittedGroups.add(group.id);
        ops.push({ type: 'group', group });
      }
    } else {
      ops.push({ type: 'joint', joint });
    }
  }
  for (const group of groupsOf(design)) {
    if (!emittedGroups.has(group.id)) ops.push({ type: 'group', group });
  }
  return ops;
}

export function moveChoices(design, installed) {
  return atomicOperations(design).map(op => {
    const operation = op.type === 'group'
      ? {
          group: op.group.id,
          kind: op.group.joints.every(id => installed.has(id)) ? 'remove' : 'insert',
        }
      : { joint: op.joint.id, kind: installed.has(op.joint.id) ? 'remove' : 'insert' };
    const check = operation.group
      ? inspectGroup(design, installed, operation)
      : inspectMove(design, installed, operation);
    return { ...operation, ...check, key: actionKey(operation) };
  });
}

export function applyMove(design, installed, operation) {
  if (operation.group) {
    const check = inspectGroup(design, installed, operation);
    if (!check.ok) return { ...check, installed };
    const group = groupsOf(design).find(item => item.id === operation.group);
    const next = new Set(installed);
    for (const id of group.joints) {
      if (operation.kind === 'insert') next.add(id);
      else next.delete(id);
    }
    return { ...check, installed: next };
  }

  const check = inspectMove(design, installed, operation);
  if (!check.ok) return { ...check, installed };
  const next = new Set(installed);
  if (operation.kind === 'insert') next.add(operation.joint);
  else next.delete(operation.joint);
  return { ...check, installed: next };
}

export function actionDirection(design, action) {
  if (action.direction) return action.direction;
  const removing = action.kind === 'remove';
  if (action.group) {
    const group = groupsOf(design).find(item => item.id === action.group);
    return group ? resolveGroupDirection(design, group, removing).direction : null;
  }
  const joint = design.joints.find(item => item.id === action.joint);
  if (!joint) return null;
  return removing ? directions[joint.direction].opposite : joint.direction;
}

export function actionLabel(design, action) {
  if (action.group) return groupActionLabel(design, action);
  const joint = design.joints.find(j => j.id === action.joint);
  if (!joint) return '未知操作';
  const moving = design.parts.find(p => p.id === joint.moving);
  const fixed = design.parts.find(p => p.id === joint.fixed);
  const verb = action.kind === 'insert' ? '推入' : '拔出';
  const dir = directions[actionDirection(design, action)];
  return verb + ' ' + joint.name + ' · ' + moving?.name + ' ' + (dir?.label ?? '方向未知') +
    ' · 基准 ' + fixed?.name;
}

function groupActionLabel(design, action) {
  const group = groupsOf(design).find(item => item.id === action.group);
  if (!group) return '未知成对组 ' + action.group;
  const removing = action.kind === 'remove';
  const verb = removing ? '成对拔出' : '成对推入';
  const { direction, shared, memberDirections } = resolveGroupDirection(design, group, removing);
  const members = group.joints
    .map(id => design.joints.find(joint => joint.id === id))
    .filter(Boolean);
  const detail = members.map(joint => joint.name + ' [' + joint.id + ']').join('＋');
  if (shared) {
    return verb + ' ' + group.name + ' · 两端同时' + directions[direction].label + ' · ' + detail;
  }
  const dirs = memberDirections.map(dir => (dir ? directions[dir].label : '方向无效')).join('／');
  return verb + ' ' + group.name + ' · 无共同推入方向（' + dirs + '）· ' + detail;
}

export function obstacleLabel(design, obstacle) {
  if (obstacle.kind === 'direction') {
    const group = groupsOf(design).find(item => item.id === obstacle.group);
    const labels = (obstacle.directions ?? [])
      .map(dir => (dir ? directions[dir]?.label ?? dir : '方向无效'))
      .join('、');
    return '接合组「' + (group?.name ?? obstacle.group) + '」两端推入方向不一致（' + labels +
      '），没有共同推入方向，整组不可操作';
  }
  if (obstacle.kind === 'grouped') {
    const joint = design.joints.find(j => j.id === obstacle.id);
    const group = groupsOf(design).find(item => item.id === obstacle.group);
    return '「' + (joint?.name ?? obstacle.id) + '」属于成对组「' + (group?.name ?? obstacle.group) +
      '」，只能与另一端在同一步同时装或拆';
  }
  const label = design.joints.find(j => j.id === obstacle.id)?.name ?? obstacle.id;
  switch (obstacle.kind) {
    case 'missing': return '等待「' + label + '」到位';
    case 'blocked': return '「' + label + '」占道';
    case 'absent': return '「' + label + '」尚未装上';
    case 'installed': return '「' + label + '」已经装上';
    default: return '接合或操作不存在';
  }
}
