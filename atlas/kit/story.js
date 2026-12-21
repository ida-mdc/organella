// A short paragraph above each figure: what it shows and how to read it, in plain sentences. It names no number, so it holds for
// any dataset; the figure and its caption carry the specifics.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const structure = key.slice(2), S = prose(structure);
  const Ns = n[0].toUpperCase() + n.slice(1) + 's';
  switch (true) {
    case key === 'dataset':
      return `The figure shows every file in the report at the same scale. `
        + `${R.objects.some(o => o.cut) ? `${Ns} that the edge of the volume cuts off are drawn pale, because only part of them was imaged. ` : ''}`
        + `The table below gives the number of ${n}s${two ? ' in each group' : ''} and the number of instances of each structure. Clicking a drawing opens it large, where it can be turned and zoomed.`;
    case key === 'cell':
      return `This figure shows a single ${n}${R.dims === 3 ? ', cut open' : ''}. It is the ${n} whose measurements lie closest to the median of all ${n}s in the report, and the figures that follow use it as their example. `
        + `Clicking a structure in the drawing opens the figure for that structure.`;
    case key === 'measured':
      return `Most values in the report come from four operations on ${R.dims === 2 ? 'pixels' : 'voxels'}: counting them, estimating a surface, tracing a centre line and measuring a distance. Each card shows one measurement on a made-up shape, together with the method and the report columns that hold it.`;
    case key === 'groups':
      return `The drawings on the left show the typical ${n} of each group. The rows on the right list the measurements that separate the groups best, sorted into sections for the ${n} itself, whole structures, single instances and distances. `
        + `Clicking a row shows only that structure in the drawings. `
        + (Math.min(...R.groups.map(g => R.objects.filter(o => o.group === g).length)) < 2
          ? `A group with a single ${n} cannot be tested, so the rows are ranked by how far apart the groups lie.`
          : `Because many measurements are tested at once, the p values are adjusted for multiple testing, and with few ${n}s per group none of them may be small.`);
    case key === 'every':
      return `Each row shows one ${n} split into its structures, and the rows are sorted by a measurement chosen in the menu. `
        + `When a group holds more ${n}s than fit, the figure shows a few of them, spread evenly along that measurement.`;
    case key === 'where':
      return `This figure shows how deep inside the ${n} each structure lies. The ${n} is divided into shells from the centre to the edge, and each line gives the share of a structure's ${R.sizeWord} in each shell. `
        + `The grey bars give each shell's share of the ${n}'s own volume, which is what an even spread would produce. The second panel turns every ${n} so that its axis points up and outlines the region that holds the densest half of each structure.`;
    case key === 'orient':
      return `The ${n}s of a tissue share one frame, so their directions can be compared. Each ${n} gets an arrow from its centre to its reference structure. Arrows that point the same way in neighbouring ${n}s show a direction that the tissue shares.`;
    case key === 'polarity':
      return `This figure uses the same axis as the previous one, and choosing a reference in either figure changes both. It shows whether each structure lies on the side of the reference within the ${n}. For each instance, the angle is taken between the axis from the centre of the ${n} to the reference and the direction to the instance. `
        + `V is the mean cosine of that angle, weighted by size. It is +1 when the whole structure lies on the side of the reference, −1 when it lies on the opposite side, and 0 when neither side is preferred.`;
    case key === 'near':
      return `For each pair of structures, the figure shows how far the ${R.dims === 2 ? 'pixels' : 'voxels'} of one lie from the other. The grey distribution is the baseline, the same distance measured from every ${R.dims === 2 ? 'pixel' : 'voxel'} of the ${n}. A structure that gathers near its target lies above the grey at short distances.`;
    case key === 'connected':
      return `An instance counts as near the target when the distance from its closest ${R.dims === 2 ? 'pixel' : 'voxel'} to the target is at most the value set with the slider. The figure gives the share of instances this close in each ${n}, both for every distance and for the chosen one. The drawing on the left colours the instances that lie within the distance.`;
    case key === 'chains':
      return `Two instances of the same structure are in contact when the distance between their closest ${R.dims === 2 ? 'pixels' : 'voxels'} is at most the gap set with the slider. A contact group is a chain of instances in which each one is in contact with the next. `
        + `The figure shows how many instances lie alone, how large the groups are, and how many neighbours each instance has within the gap.`;
    case key.startsWith('s:'):
      return `Each instance of the ${S} is drawn and measured on its own. The histogram gives the distribution of the chosen measurement over all instances, and five instances along that distribution are lettered in the drawing and shown side by side at one scale.`;
    case key.startsWith('m:') && structure === mask:
      return `This figure gives the size and shape of each ${n}, with one value per ${n}.`;
    case key.startsWith('m:'):
      return `This figure gives the measurements of the ${S} as a whole, with one value per ${n}${two ? ' and the groups side by side' : ''}.`;
    case key === 'numbers':
      return `The table lists every measurement per ${n} that the figures above are drawn from. It can be downloaded as a CSV file.`;
    case key === 'run':
      return `The last table lists what was read for each ${n}: the file it came from, its size, the number of instances of each structure and anything that could not be processed.`;
  }
  return '';
}
