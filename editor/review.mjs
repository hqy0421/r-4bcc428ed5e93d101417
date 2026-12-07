import { actionLabel, obstacleLabel, actionKey } from '../rules/moves.mjs';
import { directions, groupsOf } from '../design/model.mjs';
import { node } from './forms.mjs';

function list(tag, rows) {
  const el = node(tag);
  el.append(...rows.map(text => node('li', text)));
  return el;
}

function groupName(design, id) {
  return groupsOf(design).find(group => group.id === id)?.name ?? id;
}

function stepLabel(design, action) {
  return actionLabel(design, action);
}

function groupRoster(design) {
  const groups = groupsOf(design);
  if (!groups.length) return null;
  const rows = groups.map(group => {
    const dirs = group.joints.map(id => design.joints.find(joint => joint.id === id)?.direction ?? null);
    const shared = dirs[0] && dirs.every(dir => dir === dirs[0]);
    const members = group.joints.map(id => {
      const joint = design.joints.find(item => item.id === id);
      return (joint?.name ?? id) + ' [' + id + ']';
    }).join('、');
    if (shared) {
      return '接合组 ' + group.id + '「' + group.name + '」：' + members +
        '，共同推入方向 ' + directions[dirs[0]].label + '，只能同一步同时装或拆。';
    }
    return '接合组 ' + group.id + '「' + group.name + '」：' + members +
      '，两端方向不一致（' + dirs.map(dir => (dir ? directions[dir].label : '无效')).join('／') +
      '），没有共同推入方向，整组不可操作。';
  });
  const wrap = node('div');
  wrap.append(node('h3', '成对接合'));
  wrap.append(list('ul', rows));
  return wrap;
}

export function drawPlan(root, badge, design, plan) {
  root.replaceChildren();
  const empty = !design.joints.length;
  badge.textContent = empty ? '等待接合' : plan.solved ? '可完成' : '全局锁死';
  badge.classList.toggle('blocked', !empty && !plan.solved);
  if (empty) {
    root.append(node('p', '添加至少一道接合后即可校核。'));
    return;
  }

  const roster = groupRoster(design);
  if (roster) root.append(roster);

  const names = new Map(design.joints.map(j => [j.id, j.name]));
  const actions = plan.actions?.length ? plan.actions
    : (plan.steps ?? []).map(step => typeof step === 'string' ? { kind: 'insert', joint: step } : step);
  const steps = actions.map(action => stepLabel(design, { kind: 'insert', ...action }));
  root.append(node('h3', plan.solved ? '从散件出发的安装步骤' : '一条走到锁死的路线'));
  root.append(steps.length ? list('ol', steps) : node('p', '从散件开始便无法推入。'));
  if (plan.blockedAtEnd.length) {
    root.append(node('h3', '锁死位置'));
    root.append(list('ul', plan.blockedAtEnd.map(row => {
      const title = row.group ? '接合组「' + groupName(design, row.group) + '」' : names.get(row.joint);
      return title + '：' + row.obstacles.map(o => obstacleLabel(design, o)).join('，');
    })));
  }
  if (plan.candidates.length) {
    root.append(node('h3', '散件状态的可行起手'));
    root.append(list('ul', plan.candidates.map(choice => {
      const title = choice.group
        ? '接合组「' + groupName(design, choice.group) + '」 [' + choice.group + ']'
        : names.get(choice.joint);
      return title + (choice.canFinish ? '可继续装完' : '会进入死路');
    })));
  }
}

export function drawRun(root, design, run, report, onStep) {
  const total = design.joints.length;
  const finished = total > 0 && run.installed.size === total;
  const status = !total ? '暂无动作' : finished ? '接合已全数到位' :
    report.continuation.solved ? '从当前位置仍可继续装完' : '从当前位置无法只靠推入装完';
  root.replaceChildren(node('p', '已接合 ' + run.installed.size + ' / ' + total + ' · ' + status +
    '（成组按整步计）'));
  const continuation = new Map(report.continuation.candidates.map(c => [actionKey(c), c.canFinish]));
  for (const action of report.choices) {
    const row = node('div', null, { class: 'move' + (action.group ? ' group-move' : '') });
    const key = action.key ?? actionKey(action);
    const btn = node('button', actionLabel(design, action), {
      type: 'button', 'data-move': key, 'data-kind': action.kind,
    });
    btn.disabled = !action.ok;
    btn.addEventListener('click', () => onStep(action));
    row.append(btn);
    if (!action.ok) {
      const why = action.obstacles.map(o => obstacleLabel(design, o)).join('，');
      row.append(node('small', why, { class: 'warn' }));
    } else if (action.kind === 'insert' && continuation.get(key) === false) {
      row.append(node('small', '推入后无装完续路', { class: 'warn' }));
    }
    root.append(row);
  }
  if (run.history.length) {
    const history = node('details');
    history.append(node('summary', '操作记录（' + run.history.length + ' 步，成组算一步）'),
      list('ol', run.history.map(({ action }) => actionLabel(design, action))));
    root.append(history);
  }
}
