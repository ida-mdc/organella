// The published example reports: file name, title, and where the data come from.
export const BASE = 'https://hifis-storage.desy.de/Helmholtz/HIP/collaborations/Organella/reports/';

export const SETS = [
  { key: 'betacells_20261222', title: 'Beta cells', sub: 'two glucose conditions', source: 'FIB-SEM, Müller et al.' },
  { key: 'jrc_hela-2', title: 'HeLa cells', sub: 'first volume', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'jrc_hela-3', title: 'HeLa cells', sub: 'second volume', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'jrc_mus-liver-6', title: 'Mouse liver', sub: 'first volume', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'jrc_mus-liver-7', title: 'Mouse liver', sub: 'second volume', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'jrc_ctl-id8-2', title: 'Cytotoxic T cells', sub: 'with tumour cells', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'jrc_choroid-plexus-2', title: 'Choroid plexus', sub: 'epithelium', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'cardiomyocyte', title: 'Cardiomyocyte', sub: 'sections', source: 'EM' },
  { key: 'axon', title: 'Axons', sub: 'myelinated, sections', source: 'EM, corpus callosum' },
  { key: 'ovule', title: 'Ovule cells', sub: 'plant tissue, cell by cell', source: 'confocal, Vijayan et al.' },
  { key: 'platelet', title: 'Platelets', sub: 'sections', source: 'EM' },
  { key: 'cryoet', title: 'Cryo-ET', sub: 'tomograms', source: 'cryo-electron tomography' },
  { key: 'empiar', title: 'EMPIAR-12017', sub: '', source: 'EMPIAR' },
];

export const setOf = key => SETS.find(s => s.key === key);
export const setTitle = s => s.title + (s.sub ? `, ${s.sub}` : '');

