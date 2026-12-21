// A short paragraph above each figure: why the figure is there and what question it serves, in plain sentences. It describes
// neither the drawing nor any number; the caption does that.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const structure = key.slice(2), S = prose(structure);
  const Ns = n[0].toUpperCase() + n.slice(1) + 's';
  const vox = R.dims === 2 ? 'pixels' : 'voxels';
  switch (true) {
    case key === 'dataset':
      return `Every comparison in this report rests on the ${n}s that went into it. Before any measurement is read, it helps to know how many ${n}s there are${two ? ' in each group' : ''}, how large they are and whether some were only partly imaged, because a small or uneven sample limits what the later figures can show.`;
    case key === 'cell':
      return `A single ${n} makes the measurements concrete. The report picks the ${n} that is most typical of the dataset, so that it stands for the rest, and the figures that follow use it whenever they need an example to draw.`;
    case key === 'measured':
      return `Every number in the report is computed from the segmented ${vox}, and the same name can stand for different calculations in different tools. This figure states how each measurement is made, so that a value can be traced back to its method and to the column of the report file that holds it.`;
    case key === 'groups':
      return two
        ? `The main question of a study with ${R.groups.length > 2 ? 'several groups' : 'two groups'} is how the groups differ. This figure collects the measurements in which they differ and shows each one in the typical ${n}s, so that a difference in a number can be seen in the structures it comes from.`
        : '';
    case key === 'every':
      return `A typical ${n} hides how much the ${n}s vary. This figure shows them all side by side, so that unusual ${n}s stand out and the spread within a group can be judged before the groups are compared.`;
    case key === 'where':
      return `Two ${n}s can hold the same amount of a structure in very different places. This figure looks at position within the ${n}: whether a structure keeps to the centre or to the edge, and whether it gathers on one side.`;
    case key === 'polarity':
      return `Many ${n}s are organised along an axis, with some structures gathered towards one side. This figure measures that lean for every structure, using the same axis as the previous figure, and gives it in the terms of Polarity-JaM so that it can be compared with other studies.`;
    case key === 'orient':
      return `In a tissue, the ${n}s share one frame, and their axes can be compared with each other. This figure asks whether neighbouring ${n}s point the same way, which would show an order that reaches beyond the single ${n}.`;
    case key === 'near':
      return `Structures that work together often lie close to each other. This figure tests for that by comparing the distances between structures with the distances from every point of the ${n} to the same structure.`;
    case key === 'connected':
      return `A distance alone does not say which instances are close enough to matter, and the threshold depends on the biology. This figure lets the threshold be chosen and shows how many instances lie within it in each ${n}.`;
    case key === 'chains':
      return `Instances of one structure can lie apart or form connected networks, and a segmentation can split one network into many pieces. This figure shows how the instances touch each other and how large the groups they form are.`;
    case key.startsWith('s:'):
      return `A median per ${n} says little about the range of shapes and sizes within the ${S}. This figure goes down to single instances, so that a value can be matched to the instance it was measured on.`;
    case key.startsWith('m:') && structure === mask:
      return `The size and shape of each ${n} are the frame for every other measurement, since many structures scale with the ${n} that holds them.`;
    case key.startsWith('m:'):
      return `Some questions concern the ${S} as a whole rather than its single instances. This figure collects the measurements of the whole structure, with one value per ${n}${two ? ' and the groups side by side' : ''}.`;
    case key === 'numbers':
      return `The figures show a selection of the measurements. The table gives all of them, one row per ${n}, for anyone who wants to run their own analysis.`;
    case key === 'run':
      return `A result can only be trusted as far as the run behind it. The last table records what was read for each ${n} and whether anything could not be processed.`;
  }
  return '';
}
