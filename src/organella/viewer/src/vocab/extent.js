// What a batch of this dimensionality calls its size and shape: area and perimeter in a plane, volume and surface area in space.

/** What a batch of this dimensionality calls its size and shape metrics. */
function extentTerms() {
  return report.planar
    ? { total:'total_area', one:'area', unit:U.area, word:'area',
        boundary:'perimeter', boundaryLabel:'Perimeter (' + U.len + ')', boundaryUnit:U.len,
        round:'circularity', roundLabel:'Circularity' }
    : { total:'total_volume', one:'volume', unit:U.vol, word:'volume',
        boundary:'surface_area', boundaryLabel:'Surface area (' + U.area + ')', boundaryUnit:U.area,
        round:'sphericity', roundLabel:'Sphericity' };
}
