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

// Generated data in every layout a report can take (tests/synthetic.py, data/synthetic_cases/make.sh); ?cases=<URL> says where they are.
export const CASES_BASE = BASE + 'synthetic/';
export const CASES = [
  { key: 'cells-3d', title: 'One cell per file', sub: '3D', what: 'Two groups of six files with one cell each.' },
  { key: 'cells-2d', title: 'One cell per file', sub: '2D', what: 'Two groups of six 2D images with one cell each.' },
  { key: 'tissue-3d', title: 'Several cells per file', sub: '3D', what: 'Two groups of four files with four to seven cells each, some cut by the image edge.' },
  { key: 'tissue-2d', title: 'Several cells per file', sub: '2D', what: 'Two groups of four 2D images with several cells each.' },
  { key: 'volume-3d', title: 'No cell mask', sub: '3D', what: 'Four files without a cell mask; each file is one object.' },
  { key: 'cells-3d-60', title: 'Sixty cells, one per file', sub: '3D', what: 'Two groups of thirty files with one cell each.' },
  { key: 'groups-3d', title: 'Ten groups', sub: '3D', what: 'Ten groups of six files with one cell each.' },
  { key: 'tissue-3d-12', title: 'Twenty-four files, several cells each', sub: '3D', what: 'Two groups of twelve files with four to seven cells each.' },
];
