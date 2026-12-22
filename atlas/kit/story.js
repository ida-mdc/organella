// The story of the report, a sentence or two above each figure, in neutral voice: what comes next and which question it answers. It does
// not describe the figure; the caption does that.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const vox = R.dims === 2 ? 'pixels' : 'voxels';
  switch (true) {
    case key === 'dataset':
      return `The report starts with an overview of the dataset: the number of ${n}s${two ? ' per group' : ''}${R.objects.some(o => o.size != null) ? ' and their size distribution' : ''}.`;
    case key === 'volumes':
      return `Where one image holds several ${n}s, the ${n}s of each volume are also looked at together: where they lie, and how a metric varies within and between volumes.`;
    case key === 'cell':
      return `Based on one ${n}, the individual segmented structures can be inspected. The ${n} that is drawn can be changed in the left sidebar.`;
    case key === 'measured':
      return `All metrics in this report are defined below, together with the method used to compute them. The figure also lists the columns of the Organella output table that hold each metric.`;
    case key === 'groups':
      return two ? `The groups are compared metric by metric, and the metrics in which they differ most are listed.${R.groups.length === 2 ? ' Selecting a metric shows it on a representative ' + n + ' of each group.' : ''}` : '';
    case key === 'where':
      return `Beyond amount and morphology, the spatial distribution of each structure within the ${n} is analysed. This includes its radial depth and its position relative to the ${n} axis.`;
    case key === 'polarity':
      return `Polarisation is quantified as how strongly each structure is oriented towards a reference structure.`;
    case key === 'orient':
      return `In tissue, the orientations of neighbouring ${n}s are compared to test whether they share a common direction.`;
    case key === 'near':
      return `Spatial associations between structures are identified by comparing the distances between their ${vox} with those of all ${vox} of the ${n}.`;
    case key === 'connected':
      return `At the level of single instances, the fraction of each structure that lies within a given distance of another structure, or in contact with it, is determined.`;
    case key === 'chains':
      return `Instances of the same structure can be isolated or connected through contacts. The resulting contact networks are quantified${two ? ' and compared between groups' : ''}.`;
    case key === 'structures':
      return `The following figures report the metrics of each structure individually: first for the whole ${n}, then for each structure per instance and per ${n}.`;
    case key === 'every':
      return `The supplement provides an overview of all structures in all ${n}s of the dataset, followed by the full measurement table and the processing parameters.`;
    case key === 'numbers':
      return `The measurement table provides an overview of all values shown in the figures.`;
    case key === 'run':
      return `The processing parameters document the input files and the settings used, and list any file that could not be processed.`;
  }
  return '';
}
