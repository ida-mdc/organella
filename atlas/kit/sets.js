// The published example reports: file name, title, and where the data come from.
export const BASE = 'https://hifis-storage.desy.de/Helmholtz/HIP/collaborations/Organella/reports/';

export const SETS = [
  { key: 'betacells_published', title: 'Beta cells', sub: 'two glucose conditions', source: 'FIB-SEM, Müller et al.' },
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

// Made-up data in every shape a report can take (tests/synthetic.py, data/synthetic_cases/make.sh); ?cases=<URL> says where they are.
export const CASES_BASE = '/data/synthetic_cases/reports/';
export const CASES = [
  { key: 'cells-3d', title: 'Cells, one to a file', sub: 'in a volume', what: 'Two groups of six files, each one cell and its outline.' },
  { key: 'cells-2d', title: 'Cells, one to a file', sub: 'in a section', what: 'The same in a plane: two groups of six sections.' },
  { key: 'tissue-3d', title: 'Tissue, many cells to a file', sub: 'in a volume', what: 'Two groups of four files, each a label map of four to seven cells, some cut by the edge.' },
  { key: 'tissue-2d', title: 'Tissue, many cells to a file', sub: 'in a section', what: 'The same in a plane.' },
  { key: 'volume-3d', title: 'Whole volumes, no outline', sub: 'in a volume', what: 'Four files of one group, each file the object as a whole.' },
  { key: 'cells-3d-60', title: 'Many cells, one to a file', sub: 'in a volume', what: 'Two groups of thirty files, each one cell and its outline.' },
  { key: 'groups-3d', title: 'Many groups', sub: 'in a volume', what: 'Ten groups of six files, each one cell and its outline.' },
  { key: 'tissue-3d-12', title: 'Many files of tissue', sub: 'in a volume', what: 'Two groups of twelve files, each a label map of four to seven cells.' },
];
