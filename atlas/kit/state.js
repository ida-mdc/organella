// What a reader has chosen in the page, kept in its address: each figure's menus as `<figure>.<name>=value`, the figure being read as
// the fragment. Reloading, sharing the address, or picking another object comes back to the same choices and the same place.

const params = () => new URLSearchParams(location.search);

/** A choice of figure k, or the fallback when none is in the address. */
export function chosen(k, name, fallback = null) {
  const v = params().get(`${k}.${name}`);
  return v == null ? fallback : v;
}

/** Keep a choice of figure k in the address, without reloading; null or the default drops it. */
export function choose(k, name, value, fallback = null) {
  const p = params();
  if (value == null || value === '' || value === fallback) p.delete(`${k}.${name}`);
  else p.set(`${k}.${name}`, String(value));
  history.replaceState(null, '', `?${p}${location.hash}`);
}

/** Go to the same page with some parameters changed, keeping every choice and the place being read. */
export function reloadWith(changes) {
  const p = params();
  for (const [k, v] of Object.entries(changes)) { if (v == null) p.delete(k); else p.set(k, v); }
  location.href = `?${p}${location.hash}`;
}

/** Keep the figure nearest the top of the window in the address as the reader scrolls. */
export function followFigures(selector = '[id^="fig-"]') {
  let t;
  addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const figs = [...document.querySelectorAll(selector)];
      const at = figs.filter(f => f.getBoundingClientRect().top <= 120).pop() || figs[0];
      if (at && location.hash !== '#' + at.id) history.replaceState(null, '', `?${params()}#${at.id}`);
    }, 150);
  }, { passive: true });
}
