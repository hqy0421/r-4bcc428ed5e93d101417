import assert from 'node:assert/strict';
import { test } from 'node:test';
import { example } from '../design/examples.mjs';
import {
  createGroup, deleteJoint, validateDesign,
} from '../design/model.mjs';
import {
  applyMove, inspectGroup, moveChoices, actionLabel, obstacleLabel,
} from '../rules/moves.mjs';
import { analyze } from '../search/plan.mjs';
import { begin, takeStep, undo } from '../run/rehearsal.mjs';
import { instructionPacket, readDesign, replay, writeDesign } from '../packet/files.mjs';

// 构造一个含成组的小图纸：G1 为横梁两端（同向向下、互为先决），
// 组外 T 是会占道的挡条；X 是额外的单道接合，用于枚举交叉核对。
function richDesign() {
  const design = example('beam');
  design.joints.push({
    id: 'X', name: '辅助榫', fixed: 'gt', moving: 'bm', direction: 'E',
    requires: ['R'], blocks: ['T'],
  });
  return design;
}

test('接合组数据须为恰好两道、互不相同且不重复归属的现有接合，图纸可往返', () => {
  const beam = example('beam');
  assert.deepEqual(validateDesign(beam), []);
  assert.deepEqual(readDesign(writeDesign(beam)), beam);
  assert.deepEqual(validateDesign(example('skew')), []);
  // 旧图纸没有 groups 字段仍然合法。
  assert.deepEqual(validateDesign(example('stand')), []);

  const paired = createGroup(example('stand'), { name: '成对安装', joints: ['B', 'S'] });
  assert.deepEqual(paired.groups, [{ id: 'G1', name: '成对安装', joints: ['B', 'S'] }]);
  assert.deepEqual(validateDesign(paired), []);
  assert.equal(createGroup(example('stand'), { name: '  ', joints: ['B', 'P'] }).groups[0].name, '成对组 G1');

  const badSize = structuredClone(beam);
  badSize.groups[0].joints = ['L'];
  assert.ok(validateDesign(badSize).some(p => p.includes('恰好包含两道')));

  const dangling = structuredClone(beam);
  dangling.groups[0].joints = ['L', 'NOPE'];
  assert.ok(validateDesign(dangling).some(p => p.includes('恰好包含两道')));

  const overlap = structuredClone(beam);
  overlap.groups.push({ id: 'G2', name: '抢配组', joints: ['R', 'T'] });
  assert.ok(validateDesign(overlap).some(p => p.includes('重复成对')));

  const badName = structuredClone(beam);
  badName.groups[0].name = '';
  assert.ok(validateDesign(badName).some(p => p.includes('名称无效')));

  const notList = structuredClone(beam);
  notList.groups = { 0: 'G1' };
  assert.ok(validateDesign(notList).some(p => p.includes('接合组须为列表')));
});

test('删除成组内接合时先清理规则引用，清理后整组配对解除', () => {
  const beam = example('beam');
  assert.throws(() => deleteJoint(beam, 'L'), /先清理/);
  const cleared = structuredClone(beam);
  cleared.joints[0].requires = [];
  cleared.joints[0].blocks = [];
  cleared.joints[1].requires = [];
  const next = deleteJoint(cleared, 'L');
  assert.equal(next.groups.length, 0);
  assert.deepEqual(next.joints.map(j => j.id), ['R', 'T']);
  assert.deepEqual(validateDesign(next), []);
});

test('没有共同推入方向时整组不可操作，原因可渲染为中文障碍', () => {
  const skew = example('skew');
  const check = inspectGroup(skew, new Set(), { group: 'G1', kind: 'insert' });
  assert.equal(check.ok, false);
  assert.equal(check.direction, null);
  assert.deepEqual(check.obstacles, [
    { kind: 'direction', group: 'G1', directions: ['W', 'E'] },
  ]);
  assert.match(obstacleLabel(skew, check.obstacles[0]), /没有共同推入方向/);
  assert.match(obstacleLabel(skew, check.obstacles[0]), /向左、向右/);
  assert.match(actionLabel(skew, { group: 'G1', kind: 'insert' }), /无共同推入方向（向左／向右）/);
  const applied = applyMove(skew, new Set(), { group: 'G1', kind: 'insert' });
  assert.equal(applied.ok, false);
  assert.deepEqual([...applied.installed], []);

  const beam = example('beam');
  const insert = inspectGroup(beam, new Set(), { group: 'G1', kind: 'insert' });
  assert.equal(insert.ok, true);
  assert.equal(insert.direction, 'S');
  assert.match(actionLabel(beam, { group: 'G1', kind: 'insert', direction: 'S' }), /两端同时向下/);
  const remove = inspectGroup(beam, new Set(['L', 'R']), { group: 'G1', kind: 'remove' });
  assert.equal(remove.ok, true);
  assert.equal(remove.direction, 'N');
});

test('同组互为先决可同时满足；组外先决与挡路按操作前状态检查', () => {
  const beam = example('beam');
  // L.requires=['R']、R.requires=['L']：单看是死循环，成组后从散件即可整组推入。
  assert.equal(inspectGroup(beam, new Set(), { group: 'G1', kind: 'insert' }).ok, true);

  // 组外挡条 T 已装在操作前状态里 -> 整组被拒，且不产生突变。
  const blocked = inspectGroup(beam, new Set(['T']), { group: 'G1', kind: 'insert' });
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.obstacles, [{ kind: 'blocked', id: 'T' }]);

  // 拆组时同样检查操作前状态：T 还在就不能整组拔出。
  const removeBlocked = inspectGroup(beam, new Set(['L', 'R', 'T']), { group: 'G1', kind: 'remove' });
  assert.deepEqual(removeBlocked.obstacles, [{ kind: 'blocked', id: 'T' }]);
  const removeOk = inspectGroup(beam, new Set(['L', 'R']), { group: 'G1', kind: 'remove' });
  assert.equal(removeOk.ok, true);

  // 组外先决 J 未到位 -> missing；J 到位后整组可执行。
  const gated = {
    version: 1, name: '组外先决',
    parts: [
      { id: 'p1', name: '柱', x: 100, y: 200, finish: 'slate' },
      { id: 'p2', name: '梁', x: 380, y: 120, finish: 'oak' },
      { id: 'p3', name: '销座', x: 600, y: 200, finish: 'sage' },
    ],
    joints: [
      { id: 'A', name: '左端', fixed: 'p1', moving: 'p2', direction: 'S', requires: ['B', 'J'], blocks: [] },
      { id: 'B', name: '右端', fixed: 'p3', moving: 'p2', direction: 'S', requires: ['A'], blocks: [] },
      { id: 'J', name: '定位销', fixed: 'p1', moving: 'p3', direction: 'E', requires: [], blocks: [] },
    ],
    groups: [{ id: 'G1', name: '梁组', joints: ['A', 'B'] }],
  };
  assert.deepEqual(
    inspectGroup(gated, new Set(), { group: 'G1', kind: 'insert' }).obstacles,
    [{ kind: 'missing', id: 'J' }],
  );
  assert.equal(inspectGroup(gated, new Set(['J']), { group: 'G1', kind: 'insert' }).ok, true);

  // 组内互为挡路属于同一原子切换，不按操作前状态卡整组（装/拆对称）。
  const internalBlock = {
    version: 1, name: '组内互挡',
    parts: [
      { id: 'p1', name: '柱1', x: 100, y: 200, finish: 'oak' },
      { id: 'p2', name: '柱2', x: 600, y: 200, finish: 'oak' },
      { id: 'bm', name: '梁', x: 350, y: 120, finish: 'oak' },
    ],
    joints: [
      { id: 'A', name: 'A端', fixed: 'p1', moving: 'bm', direction: 'S', requires: [], blocks: ['B'] },
      { id: 'B', name: 'B端', fixed: 'p2', moving: 'bm', direction: 'S', requires: [], blocks: [] },
    ],
    groups: [{ id: 'G1', name: '成对梁', joints: ['A', 'B'] }],
  };
  const inserted = applyMove(internalBlock, new Set(), { group: 'G1', kind: 'insert' });
  assert.equal(inserted.ok, true);
  assert.deepEqual([...inserted.installed].sort(), ['A', 'B']);
  const removed = applyMove(internalBlock, inserted.installed, { group: 'G1', kind: 'remove' });
  assert.equal(removed.ok, true);
  assert.deepEqual([...removed.installed], []);

  // 成员接合不能被单独操作。
  const solo = applyMove(beam, new Set(), { joint: 'L', kind: 'insert' });
  assert.equal(solo.ok, false);
  assert.deepEqual(solo.obstacles, [{ kind: 'grouped', id: 'L', group: 'G1' }]);
});

test('排练选项按原子动作列出：每组一行，成员不再单独成行', () => {
  const beam = example('beam');
  const choices = moveChoices(beam, new Set());
  assert.deepEqual(choices.map(c => c.key), ['group:G1', 'T']);
  assert.equal(choices[0].group, 'G1');
  assert.equal(choices[0].ok, true);
  assert.equal(choices[1].joint, 'T');
  assert.equal(moveChoices(beam, new Set(['L', 'R'])).find(c => c.key === 'group:G1').kind, 'remove');
});

test('全局校核把成组当作一个原子步，给出整组路线与起手判定', () => {
  const beam = example('beam');
  const plan = analyze(beam);
  assert.equal(plan.solved, true);
  assert.deepEqual(plan.actions, [
    { kind: 'insert', group: 'G1' },
    { kind: 'insert', joint: 'T' },
  ]);
  assert.deepEqual(plan.steps, plan.actions);
  assert.deepEqual(plan.candidates, [
    { group: 'G1', canFinish: true },
    { joint: 'T', canFinish: false },
  ]);

  const skew = example('skew');
  const dead = analyze(skew);
  assert.equal(dead.solved, false);
  assert.deepEqual(dead.actions, []);
  assert.deepEqual(dead.candidates, []);
  assert.deepEqual(dead.blockedAtEnd, [{
    group: 'G1',
    obstacles: [{ kind: 'direction', group: 'G1', directions: ['W', 'E'] }],
  }]);

  // 没有成组时的互为先决死循环依旧无解，且没有可行起手。
  const cycle = {
    version: 1, name: '互先决',
    parts: [
      { id: 'p1', name: '甲', x: 100, y: 100, finish: 'oak' },
      { id: 'p2', name: '乙', x: 300, y: 100, finish: 'oak' },
    ],
    joints: [
      { id: 'A', name: 'A接合', fixed: 'p1', moving: 'p2', direction: 'N', requires: ['B'], blocks: [] },
      { id: 'B', name: 'B接合', fixed: 'p1', moving: 'p2', direction: 'N', requires: ['A'], blocks: [] },
    ],
  };
  const cyclePlan = analyze(cycle);
  assert.equal(cyclePlan.solved, false);
  assert.deepEqual(cyclePlan.candidates, []);
});

test('成组搜索结果与独立的原子动作枚举器在所有状态掩码上一致', () => {
  const design = richDesign();

  function bruteSolved(installed) {
    const byId = new Map(design.joints.map(j => [j.id, j]));
    const groupOf = new Map();
    for (const group of design.groups) for (const id of group.joints) groupOf.set(id, group);
    const ops = [
      ...design.joints.filter(j => !groupOf.has(j.id)).map(j => ({ type: 'joint', joint: j })),
      ...design.groups.map(group => ({ type: 'group', group })),
    ];
    const canApply = (op, state) => {
      if (op.type === 'joint') {
        const j = op.joint;
        if (state.has(j.id)) return false;
        return j.requires.every(r => state.has(r)) && j.blocks.every(b => !state.has(b));
      }
      const g = op.group;
      if (g.joints.some(id => state.has(id))) return false;
      const dirs = g.joints.map(id => byId.get(id).direction);
      if (!dirs[0] || !dirs.every(d => d === dirs[0])) return false;
      const internal = new Set(g.joints);
      for (const id of g.joints) {
        const j = byId.get(id);
        for (const r of j.requires) if (!internal.has(r) && !state.has(r)) return false;
        for (const b of j.blocks) if (!internal.has(b) && state.has(b)) return false;
      }
      return true;
    };
    const grow = (op, state) => {
      const next = new Set(state);
      if (op.type === 'joint') next.add(op.joint.id);
      else op.group.joints.forEach(id => next.add(id));
      return next;
    };
    const dfs = state => {
      if (state.size === design.joints.length) return true;
      for (const op of ops) if (canApply(op, state) && dfs(grow(op, state))) return true;
      return false;
    };
    return dfs(new Set(installed));
  }

  for (let mask = 0; mask < 1 << design.joints.length; mask++) {
    const installed = new Set(design.joints.filter((_, i) => mask & (1 << i)).map(j => j.id));
    const result = analyze(design, installed);
    assert.equal(result.solved, bruteSolved(installed), 'mask ' + mask + ' solved');
    for (const branch of result.candidates) {
      const after = new Set(installed);
      if (branch.group) {
        design.groups.find(g => g.id === branch.group).joints.forEach(id => after.add(id));
      } else {
        after.add(branch.joint);
      }
      assert.equal(branch.canFinish, bruteSolved(after), 'mask ' + mask + ' branch ' + JSON.stringify(branch));
    }
    let end = installed;
    for (const action of result.actions) {
      const step = applyMove(design, end, action);
      assert.equal(step.ok, true, 'path action ' + JSON.stringify(action));
      end = step.installed;
    }
    if (result.solved) assert.equal(end.size, design.joints.length);
    else assert.ok(result.blockedAtEnd.every(row => row.obstacles.length > 0));
  }
});

test('手动排练把整组记为一步：同时改两个接合、拒绝无突变、撤销回整组之前', () => {
  const beam = example('beam');
  const initial = begin();
  const groupStep = takeStep(beam, initial, { group: 'G1', kind: 'insert' });
  assert.ok(groupStep.result.ok);
  assert.deepEqual([...initial.installed], []); // 原状态不被修改
  assert.deepEqual([...groupStep.run.installed].sort(), ['L', 'R']);
  assert.deepEqual(groupStep.run.history[0].action, { group: 'G1', kind: 'insert', direction: 'S' });

  const blockedRun = { installed: new Set(['T']), history: [] };
  const rejected = takeStep(beam, blockedRun, { group: 'G1', kind: 'insert' });
  assert.equal(rejected.result.ok, false);
  assert.equal(rejected.run, blockedRun);
  assert.deepEqual(rejected.result.obstacles, [{ kind: 'blocked', id: 'T' }]);

  let run = groupStep.run;
  run = takeStep(beam, run, { joint: 'T', kind: 'insert' }).run;
  assert.equal(run.history.length, 2);
  const badRemove = takeStep(beam, run, { group: 'G1', kind: 'remove' });
  assert.equal(badRemove.result.ok, false);
  assert.equal(badRemove.run, run);
  run = takeStep(beam, run, { joint: 'T', kind: 'remove' }).run;
  assert.equal(takeStep(beam, run, { group: 'G1', kind: 'remove' }).result.ok, true);
  run = takeStep(beam, run, { group: 'G1', kind: 'remove' }).run;
  assert.deepEqual([...run.installed], []);
  assert.equal(run.history.length, 4); // G1装、T装、T拆、G1拆，每组只算一步
  const undone = undo(run);
  assert.deepEqual([...undone.installed].sort(), ['L', 'R']);
  assert.equal(undone.history.length, 3);
});

test('导出工序按整组记步，安装与拆离都逐步复验并包含组名册', () => {
  const beam = example('beam');
  const plan = analyze(beam);
  const packet = instructionPacket(beam, plan.actions);

  assert.equal(packet.assembly.length, 2);
  assert.deepEqual(packet.assembly[0], {
    group: 'G1', joints: ['L', 'R'], kind: 'insert', direction: 'S', installed: ['L', 'R'],
  });
  assert.equal(packet.assembly[1].joint, 'T');
  assert.deepEqual(packet.assembly[1].installed, ['L', 'R', 'T']);

  assert.equal(packet.teardown.length, 2);
  assert.equal(packet.teardown[0].joint, 'T');
  assert.equal(packet.teardown[0].direction, 'W');
  assert.deepEqual(packet.teardown[0].installed, ['L', 'R']);
  assert.equal(packet.teardown[1].group, 'G1');
  assert.equal(packet.teardown[1].direction, 'N');
  assert.deepEqual(packet.teardown[1].installed, []);

  assert.match(packet.text, /成对接合（按整组记步）/);
  assert.match(packet.text, /接合组 G1 横梁双端成对：L 横梁左端卡入、R 横梁右端卡入；共同推入方向 向下/);
  assert.match(packet.text, /1\. \[组 G1\] 成对推入 横梁双端成对 · 两端同时向下/);
  assert.match(packet.text, /操作后已接合：L、R。/);
  assert.match(packet.text, /2\. \[组 G1\] 成对拔出 横梁双端成对 · 两端同时向上/);
  assert.match(packet.text, /操作后已接合：无。/);

  // 旧的字符串接合 ID 与新描述符可以混用。
  const mixed = instructionPacket(beam, [{ group: 'G1' }, 'T']);
  assert.deepEqual(mixed.assembly.map(s => s.group ?? s.joint), ['G1', 'T']);

  // 不可操作的组无法导出：回放第一步即按整组编号报错。
  const skew = example('skew');
  assert.throws(() => instructionPacket(skew, [{ group: 'G1' }]), /第 1 步无法执行（G1）/);

  // replay 直接支持组动作并记录组内接合。
  const replayed = replay(beam, [{ group: 'G1', kind: 'insert' }]);
  assert.deepEqual([...replayed.installed].sort(), ['L', 'R']);
  assert.equal(replayed.steps[0].group, 'G1');
  assert.deepEqual(replayed.steps[0].joints, ['L', 'R']);
});
