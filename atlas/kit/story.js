// A short paragraph above each figure: what we have just seen, and why we look at this next. It names no number the
// report did not state, so it holds for any dataset; the figure and its caption carry the specifics.
import { pretty, prose } from './style.js';

export function story(key, R) {
  const n = R.noun, mask = R.mask, two = R.groups.length > 1;
  const structure = key.slice(2), S = prose(structure);
  switch (true) {
    case key === 'dataset':
      return `This is everything that went into the report. Every file is drawn at the same scale, so a large ${n} looks large. `
        + `${R.objects.some(o => o.cut) ? `A ${n} that the edge of the volume cuts off is pale, because we only see part of it. ` : ''}`
        + `${two ? `Underneath, the counts show how much each group has to say: a comparison can be no better than the number of ${n}s behind it.` : `Underneath, the counts show how many ${n}s the numbers will rest on.`}`;
    case key === 'cell':
      return `Now one ${n} on its own${R.dims === 3 ? ', cut open' : ''}. We took the one closest to the median over all measurements, so that it stands for the rest and is not simply the best looking one. `
        + `The next figures use it as the example. A click on a structure jumps to the figure for it.`;
    case key === 'measured':
      return `Before comparing anything we should say how the numbers are made. A few operations on voxels produce almost every value in this report: counting them, estimating a surface, tracing a skeleton and measuring a distance. Each is shown once on a small example, so that the figures after this can use the names.`;
    case key === 'groups':
      return `Do the groups differ? On the left is the typical ${n} of each group. On the right, the measurements that separate the groups most are ranked, which tells you where to look first. `
        + `Many measurements were compared, so a small ${n} count may leave no single difference clear; the rest of the report is for following the leads.`;
    case key === 'every':
      return `One example can mislead, so here are all of them. Each row is one ${n} taken apart into its structures, in the order of one measurement that you can change. `
        + `If the rows look alike down the page the ${n}s are alike. A row that stands out is a ${n} to open up.`;
    case key === 'where':
      return `Next, where things lie inside the ${n}. We measure each instance's depth from the centre to the edge and ask in which ring a structure's ${R.sizeWord} sits. `
        + `The grey bars show what an even spread would give, so a line means something only against them.`;
    case key === 'orient':
      return `Does the ${n} have a front and a back? Every ${n} gets an arrow from its centre to its reference structure. If the arrows of different ${n}s agree, the structure sits on the same side in all of them. If they point everywhere, there is no shared direction.`;
    case key === 'polarity':
      return `The same question inside one ${n}: does each structure lie towards the reference structure or away from it? A value near +1 means all of it is on that side, −1 means all of it is on the other side, and 0 means neither side is preferred.`;
    case key === 'near':
      return `Which structures lie close to which? For each pair we measure how far the voxels of one are from the other. The grey is the baseline, the distances that random places in the ${n} would have. A structure that lies next to its target runs above the grey at short distances.`;
    case key === 'connected':
      return `A distribution of distances hides how many instances are actually close. Here you choose a distance, and an instance counts as near the target when its surface is within it. Move the slider and the drawing on the left follows.`;
    case key === 'chains':
      return `Instances of one structure can touch and form chains. Two of them are in contact when they are closer than a gap you choose, and a contact group is a chain of such contacts. The figure shows whether the structure is mostly separate pieces or one connected network.`;
    case key.startsWith('s:'):
      return `${pretty(structure)} is made of many pieces, and a number for the whole ${n} can hide how different they are. Here every instance is drawn and measured, so you can see the spread, the odd ones, and how they sit in the ${n}.`;
    case key.startsWith('m:') && structure === mask:
      return `The ${n} itself: how large it is and what shape it has. These values are the context for everything inside it.`;
    case key.startsWith('m:'):
      return `The ${S} as a whole, one value per ${n}${two ? ', with the groups side by side' : ''}. This is the figure to read for how much of it there is and how it is arranged, before turning to single instances.`;
    case key === 'numbers':
      return `Every figure above is drawn from these values. The table has a row per measurement so that you can check a number or take it elsewhere.`;
    case key === 'run':
      return `Last, what was read: one row per ${n}, with the file it came from and what was found in it.`;
  }
  return '';
}
