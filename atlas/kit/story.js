// The story of the report, a sentence or two above each figure: what we look at next and which question it answers. It does
// not describe the figure; the caption does that.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const vox = R.dims === 2 ? 'pixels' : 'voxels';
  switch (true) {
    case key === 'dataset':
      return `We first give an overview of the dataset: the number of ${n}s${two ? ' per group' : ''} and their size distribution.`;
    case key === 'cell':
      return `A representative ${n}, the one closest to the median on all metrics, shows which structures were segmented and how they are arranged.`;
    case key === 'measured':
      return `All metrics in this report are defined below, together with the method used to compute each.`;
    case key === 'groups':
      return two ? `We compared all metrics between the groups to identify which differ significantly, and by how much.` : '';
    case key === 'where':
      return `Beyond amount and morphology, we analysed the spatial distribution of each structure within the ${n}: its radial depth and its position relative to the ${n} axis.`;
    case key === 'polarity':
      return `To quantify polarisation, we measured how strongly each structure is oriented towards a reference structure.`;
    case key === 'orient':
      return `In tissue, we tested whether neighbouring ${n}s share a common orientation.`;
    case key === 'near':
      return `To identify spatial associations between structures, we compared the distances between their ${vox} with those of all ${vox} of the ${n}.`;
    case key === 'connected':
      return `At the level of single instances, we determined the fraction of each structure that lies within a given distance of another structure, or in contact with it.`;
    case key === 'chains':
      return `Instances of the same structure can be isolated or connected through contacts. We quantified the resulting contact networks${two ? ' and compared them between groups' : ''}.`;
    case key === 'structures':
      return `The following figures report the metrics of each structure individually: first for the ${n} as a whole, then for each structure per instance and per ${n}.`;
    case key === 'every':
      return `The supplement shows all ${n}s of the dataset at the same scale, followed by the full measurement table and the run parameters.`;
    case key === 'numbers':
      return `The measurement table lists every value shown in the figures.`;
    case key === 'run':
      return `The run parameters document the input files, the settings used and any file that could not be processed.`;
  }
  return '';
}
