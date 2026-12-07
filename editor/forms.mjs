import {
  createGroup, deleteJoint, deletePart, directions, finishes, groupForJoint,
  groupsOf, nextId, removeGroup, updateGroup,
} from '../design/model.mjs';

export function node(tag, text, attrs = {}) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

export function optionList(select, items, value) {
  select.replaceChildren(...items.map(([key, label]) => node('option', label, { value: key })));
  select.value = value;
  return select;
}

function field(label, control) {
  const wrapper = node('label', label);
  wrapper.append(control);
  return wrapper;
}

function selectField(name, label, choices, value) {
  return field(label, optionList(node('select', null, { name, required: '' }), choices, value));
}

function textField(value) {
  const input = node('input', null, { name: 'name', maxlength: 60, required: '' });
  input.value = value;
  return field('名称', input);
}

function coordinates(part) {
  const row = node('div', null, { class: 'form-grid' });
  for (const [axis, max] of [['x', 730], ['y', 470]]) {
    const input = node('input', null, {
      name: axis, type: 'number', min: 30, max, step: 'any', required: '',
    });
    input.value = part[axis];
    row.append(field(axis.toUpperCase() + ' 坐标', input));
  }
  return row;
}

function referenceFields(design, joint) {
  const grid = node('div', null, { class: 'form-grid' });
  for (const [key, label] of [['requires', '先决接合'], ['blocks', '挡路接合']]) {
    const set = node('fieldset');
    set.append(node('legend', label));
    const choices = design.joints.filter(j => j.id !== joint.id);
    if (!choices.length) set.append(node('p', '暂无其他接合', { class: 'muted' }));
    for (const item of choices) {
      const input = node('input', null, { type: 'checkbox', name: key, value: item.id });
      input.checked = joint[key].includes(item.id);
      const wrapper = node('label');
      wrapper.append(input, item.name + ' [' + item.id + ']');
      set.append(wrapper);
    }
    grid.append(set);
  }
  return grid;
}

// 接合表单里的成对设置：已入组则展示组信息并可跳转到组编辑；
// 未入组则可选择另一道尚未成组的接合，保存时一并建立接合组。
function pairingField(design, joint, navigate) {
  const current = groupForJoint(design, joint.id);
  const box = node('div', null, { class: 'pair-box' });
  if (current) {
    const partnerId = current.joints.find(id => id !== joint.id);
    const partner = design.joints.find(item => item.id === partnerId);
    box.append(node('p', '本接合属于成对组「' + current.name + '」 [' + current.id +
      ']，与「' + (partner?.name ?? partnerId) + '」只能在同一步同时装或拆。', { class: 'muted' }));
    const edit = node('button', '编辑成对组', { type: 'button' });
    edit.addEventListener('click', () => navigate?.({ kind: 'group', id: current.id }));
    box.append(edit);
    return box;
  }

  const used = new Set(groupsOf(design).flatMap(group => group.joints));
  const choices = [['', '不成对：本接合单独装拆']];
  for (const other of design.joints) {
    if (other.id === joint.id || used.has(other.id)) continue;
    choices.push([other.id, '与 ' + other.name + ' [' + other.id + '] 成对']);
  }
  const select = optionList(node('select', null, { name: 'pairWith' }), choices, '');
  const nameInput = node('input', null, {
    name: 'pairName', maxlength: 60, placeholder: '成对组名称（留空自动命名）',
  });
  box.append(field('成对另一端（两道接合成对）', select), field('成对组名称', nameInput));
  return box;
}

function groupForm(design, group, dispatch, navigate) {
  const form = node('form', null, { 'aria-label': '接合组属性' });
  form.append(textField(group.name));

  const choices = design.joints.map(joint => [joint.id, joint.name + ' [' + joint.id + ']']);
  const grid = node('div', null, { class: 'form-grid' });
  grid.append(
    selectField('memberA', '第一道接合', choices, group.joints[0]),
    selectField('memberB', '第二道接合', choices, group.joints[1]),
  );
  form.append(grid);

  const [first, second] = group.joints.map(id => design.joints.find(joint => joint.id === id));
  const dirs = [first?.direction ?? null, second?.direction ?? null];
  const shared = dirs[0] && dirs[0] === dirs[1];
  form.append(node('p', shared
    ? '共同推入方向：' + directions[dirs[0]].label + '。整组只作为一步同时装入或拆出；同组互为先决可同时满足，组外先决与挡路仍按操作前状态检查。'
    : '两端推入方向不一致（' + dirs.map(dir => (dir ? directions[dir].label : '无效')).join('／') +
      '），没有共同推入方向，整组当前不可操作。请把两道接合改成同一方向，或解除成对。',
    { class: shared ? 'muted' : 'warn' }));

  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = new FormData(form);
    const joints = [values.get('memberA'), values.get('memberB')];
    dispatch(
      () => updateGroup(design, group.id, { name: values.get('name').trim(), joints }),
      { kind: 'group', id: group.id },
    );
  });

  const actions = node('div', null, { class: 'tools' });
  actions.append(node('button', '保存组', { type: 'submit' }));
  const remove = node('button', '解除成对（保留接合）', { type: 'button' });
  remove.addEventListener('click', () => dispatch(() => removeGroup(design, group.id), null));
  actions.append(remove);
  form.append(actions);
  return form;
}

export function drawFields(root, design, selection, dispatch, navigate) {
  root.replaceChildren();
  if (!selection) {
    root.append(node('p', '选择画布上的构件、接合或接合组以编辑。', { class: 'muted' }));
    return;
  }
  const { kind, id } = selection;

  if (kind === 'group') {
    const group = groupsOf(design).find(item => item.id === id);
    if (!group) {
      root.append(node('p', '该接合组不存在。', { class: 'muted' }));
      return;
    }
    root.append(groupForm(design, group, dispatch, navigate));
    return;
  }

  const isPart = kind === 'part';
  const groupKey = isPart ? 'parts' : 'joints';
  const existing = design[groupKey].find(item => item.id === id);
  const form = node('form', null, { 'aria-label': isPart ? '构件属性' : '接合属性' });

  if (isPart) {
    const part = existing ?? { id: nextId(design.parts, 'C'), name: '', x: 380, y: 250, finish: 'oak' };
    form.append(textField(part.name), coordinates(part),
      selectField('finish', '标色', Object.entries(finishes), part.finish));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const values = new FormData(form);
      dispatch(() => save(design, groupKey, {
        id: part.id, name: values.get('name').trim(), x: Number(values.get('x')),
        y: Number(values.get('y')), finish: values.get('finish'),
      }), { kind, id: part.id });
    });
  } else {
    const joint = existing ?? {
      id: nextId(design.joints, 'J'), name: '', fixed: design.parts[0].id,
      moving: design.parts[1].id, direction: 'W', requires: [], blocks: [],
    };
    const parts = design.parts.map(p => [p.id, p.name + ' [' + p.id + ']']);
    const dirs = Object.entries(directions).map(([key, value]) => [key, value.label]);
    const endpoints = node('div', null, { class: 'form-grid' });
    endpoints.append(selectField('fixed', '基准端', parts, joint.fixed),
      selectField('moving', '移动端', parts, joint.moving));
    form.append(textField(joint.name), endpoints,
      selectField('direction', '推入方向', dirs, joint.direction), referenceFields(design, joint),
      pairingField(design, joint, navigate));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const values = new FormData(form);
      const item = {
        id: joint.id, name: values.get('name').trim(), fixed: values.get('fixed'),
        moving: values.get('moving'), direction: values.get('direction'),
        requires: values.getAll('requires'), blocks: values.getAll('blocks'),
      };
      const pairWith = values.get('pairWith') || '';
      const pairName = (values.get('pairName') || '').trim();
      dispatch(() => {
        let next = save(design, groupKey, item);
        if (pairWith) next = createGroup(next, { name: pairName || undefined, joints: [item.id, pairWith] });
        return next;
      }, { kind, id: joint.id });
    });
  }

  const actions = node('div', null, { class: 'tools' });
  actions.append(node('button', existing ? '保存' : '添加到图纸', { type: 'submit' }));
  if (existing) {
    const remove = node('button', '删除', { type: 'button' });
    remove.addEventListener('click', () => dispatch(() => (isPart ? deletePart : deleteJoint)(design, id), null));
    actions.append(remove);
  }
  form.append(actions);
  root.append(form);
}

function save(design, group, item) {
  const exists = design[group].some(({ id }) => id === item.id);
  const next = exists ? design[group].map(old => old.id === item.id ? item : old) : [...design[group], item];
  return { ...design, [group]: next };
}
