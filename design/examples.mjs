import { emptyDesign } from './model.mjs';

const upright = { id: 'upright', name: '左立柱', x: 160, y: 249, finish: 'slate' };
const shelf = { id: 'shelf', name: '展示层板', x: 394, y: 157, finish: 'oak' };
const stop = { id: 'stop', name: '侧挡条', x: 404, y: 347, finish: 'sage' };
const plate = { id: 'plate', name: '铭牌', x: 594, y: 320, finish: 'oak' };

const joins = {
  rail: { id: 'B', name: '挡条入柱', fixed: 'upright', moving: 'stop', direction: 'N', requires: [], blocks: [] },
  shelf: { id: 'S', name: '层板入柱', fixed: 'upright', moving: 'shelf', direction: 'W', requires: [], blocks: ['B'] },
  plate: { id: 'P', name: '铭牌入挡条', fixed: 'stop', moving: 'plate', direction: 'W', requires: ['B'], blocks: [] },
};

// 成对横梁样件：横梁两端同为向下推入，配成一组后必须同一步卡入。
// 两端互为先决（单独看是死循环），组外挡条 T 仍按操作前状态检查。
const postLeft = { id: 'pl', name: '左立柱', x: 172, y: 268, finish: 'slate' };
const postRight = { id: 'pr', name: '右立柱', x: 588, y: 268, finish: 'slate' };
const beam = { id: 'bm', name: '横梁', x: 380, y: 118, finish: 'oak' };
const guide = { id: 'gt', name: '通道挡条', x: 380, y: 392, finish: 'sage' };

const beamJoins = {
  left: { id: 'L', name: '横梁左端卡入', fixed: 'pl', moving: 'bm', direction: 'S', requires: ['R'], blocks: ['T'] },
  right: { id: 'R', name: '横梁右端卡入', fixed: 'pr', moving: 'bm', direction: 'S', requires: ['L'], blocks: [] },
  guide: { id: 'T', name: '挡条入柱', fixed: 'pl', moving: 'gt', direction: 'E', requires: [], blocks: [] },
};

// 异向成对样件：两端推入方向相反，没有共同方向，整组不可操作。
const skewLeft = { id: 'sl', name: '左柱', x: 172, y: 268, finish: 'slate' };
const skewRight = { id: 'sr', name: '右柱', x: 588, y: 268, finish: 'slate' };
const skewBeam = { id: 'sb', name: '横梁', x: 380, y: 118, finish: 'oak' };

const examples = {
  stand: {
    version: 1, name: '三层展架', parts: [upright, shelf, stop, plate],
    joints: [joins.rail, joins.shelf, joins.plate],
  },
  mutual: {
    version: 1, name: '双侧互挡', parts: [upright, shelf, stop],
    joints: [{ ...joins.rail, blocks: ['S'] }, joins.shelf],
  },
  beam: {
    version: 1, name: '成对横梁',
    parts: [postLeft, postRight, beam, guide],
    joints: [beamJoins.left, beamJoins.right, beamJoins.guide],
    groups: [{ id: 'G1', name: '横梁双端成对', joints: ['L', 'R'] }],
  },
  skew: {
    version: 1, name: '异向成对',
    parts: [skewLeft, skewRight, skewBeam],
    joints: [
      { id: 'L', name: '横梁左端', fixed: 'sl', moving: 'sb', direction: 'W', requires: [], blocks: [] },
      { id: 'R', name: '横梁右端', fixed: 'sr', moving: 'sb', direction: 'E', requires: [], blocks: [] },
    ],
    groups: [{ id: 'G1', name: '两端异向成对', joints: ['L', 'R'] }],
  },
};

export function example(key) {
  return key === 'empty' ? emptyDesign() : structuredClone(examples[key]);
}
