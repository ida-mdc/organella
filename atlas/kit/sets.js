// The published example reports: file name, title, and where the data come from.
const DCACHE = 'https://hifis-storage.desy.de/Helmholtz/HIP/collaborations/Organella/reports/';
export const BASE = DCACHE + '20261222/';

export const SETS = [
  { key: 'betacells', title: 'Beta cells', sub: 'two glucose conditions', source: 'FIB-SEM, Müller et al.' },
  { key: 'ovule', title: 'Ovule cells', sub: 'plant tissue, cell by cell', source: 'confocal, Vijayan et al.' },
  { key: 'jurkat', title: 'Jurkat cells', sub: 'one volume, cell by cell', source: 'FIB-SEM, OpenOrganelle' },
  { key: 'cardiomyocyte', title: 'Cardiomyocyte', sub: 'sections', source: 'EM' },
  { key: 'axon', title: 'Axons', sub: 'myelinated, sections', source: 'EM, corpus callosum' },
  { key: 'platelet', title: 'Platelets', sub: 'sections', source: 'EM' },
  { key: 'diatoms', title: 'Diatoms', sub: 'two species', source: 'FIB-SEM, BioImage Archive' },
  { key: 'diatoms_iron', title: 'Diatoms', sub: 'two species at two iron levels', source: 'FIB-SEM' },
];

export const setOf = key => SETS.find(s => s.key === key);
export const setTitle = s => s.title + (s.sub ? `, ${s.sub}` : '');

