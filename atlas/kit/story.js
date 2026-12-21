// The story of the report, a sentence or two above each figure: what we look at next and which question it answers. It does
// not describe the figure; the caption does that.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const structure = key.slice(2), S = prose(structure);
  const Ns = n[0].toUpperCase() + n.slice(1) + 's';
  const vox = R.dims === 2 ? 'pixels' : 'voxels';
  switch (true) {
    case key === 'dataset':
      return `We start with what was imaged: how many ${n}s there are${two ? ' in each group' : ''} and how they compare in size.`;
    case key === 'cell':
      return `Next we look at one ${n} closely, the one most like all the others, and see what it is made of.`;
    case key === 'measured':
      return `Before reading any numbers, we state how each of them is measured.`;
    case key === 'groups':
      return two ? `This brings us to the main question of the study, which is how the groups differ.` : '';
    case key === 'every':
      return `A typical ${n} hides the variation between ${n}s, so we look at all of them side by side.`;
    case key === 'where':
      return `Amounts are only part of the picture. We now ask where each structure sits inside the ${n}: near the centre or near the edge, and on which side.`;
    case key === 'polarity':
      return `If structures gather on one side, the ${n} is polarised. We measure how strongly each structure leans towards a chosen reference.`;
    case key === 'orient':
      return `In a tissue, neighbouring ${n}s may share a direction. We ask whether they point the same way.`;
    case key === 'near':
      return `Structures that work together often lie close to each other. We ask which structures lie closer to each other than to the rest of the ${n}.`;
    case key === 'connected':
      return `We then count how many instances lie within a chosen distance of another structure. At the smallest distance, this shows which structures physically touch.`;
    case key === 'chains':
      return `Instances of one structure can lie apart or touch and form networks. We look at how they connect.`;
    case key.startsWith('s:'):
      return `We turn to the ${S} and look at its instances one by one.`;
    case key.startsWith('m:') && structure === mask:
      return `The size and shape of the ${n} itself set the frame for everything inside it.`;
    case key.startsWith('m:'):
      return `Some questions concern the ${S} as a whole rather than its single instances.`;
    case key === 'numbers':
      return `Every number behind the figures is listed here for further analysis.`;
    case key === 'run':
      return `Finally, we record what was read and whether anything could not be processed.`;
  }
  return '';
}
