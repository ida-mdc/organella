// Finer levels on demand for a panel opened large. A mesh drawn from the coarse level of a structure's tileset (cell.js marks it with
// userData.stream, the tileset's URL) is joined by a 3D Tiles renderer over the same tileset: as the reader zooms in, it reads the finer
// tiles of what is in view, by range from the archive, and the coarse mesh is hidden once tiles are shown.
import { archive, gltf } from './tiles.js';

// How wide a tile's error may look on screen, in pixels, before the next finer level is read.
const ERROR_PX = 6;
let library = null;
const tilesLibrary = () => library ??= import('3d-tiles-renderer/three');

/**
 * Streams the tilesets of the panel's coarse meshes. onChange is called when tiles arrive and the picture should be drawn again.
 * Returns { update(width, height): before each drawing, at the drawing's size in pixels; dispose(): back to the coarse meshes }.
 */
export async function streamTiles(panel, onChange) {
  const coarse = [];
  panel.scene.traverse(o => { if (o.isMesh && o.userData.stream) coarse.push(o); });
  if (!coarse.length) return null;
  const { TilesRenderer } = await tilesLibrary();
  const entries = coarse.map(mesh => {
    // The renderer asks for absolute URLs: the prefix is made absolute to match them.
    const url = new URL(mesh.userData.stream, location.href).href, prefix = url + '/', read = archive(url);
    const tiles = new TilesRenderer(prefix + 'tileset.json');
    // A tileset in a .3tz is asked for as <archive>/<name>; each name is answered from the archive.
    tiles.registerPlugin({ name: 'ATLAS_3TZ', fetchData: u => {
      if (!u.startsWith(prefix)) return null;
      const name = decodeURIComponent(u.slice(prefix.length).split('?')[0]);
      return read(name).then(b => b ? new Response(b) : new Response(null, { status: 404 }));
    } });
    tiles.manager.addHandler(/\.glb$/i, gltf());
    tiles.errorTarget = ERROR_PX;
    // Each tile takes the coarse mesh's material: its colour, its see-through and its section.
    tiles.addEventListener('load-model', e => e.scene.traverse(c => { if (c.isMesh) { c.geometry.computeVertexNormals(); c.material = mesh.material; c.renderOrder = mesh.renderOrder; } }));
    tiles.addEventListener('tiles-load-end', onChange);
    tiles.addEventListener('load-model', onChange);
    tiles.addEventListener('needs-update', onChange);
    tiles.addEventListener('load-error', e => console.warn('a tile would not load:', e.url, e.error));
    panel.scene.add(tiles.group);
    return { mesh, tiles };
  });
  return {
    update(width, height) {
      panel.cam.updateMatrixWorld();
      for (const { mesh, tiles } of entries) {
        tiles.setCamera(panel.cam); tiles.setResolution(panel.cam, width, height); tiles.update();
        // The renderer keeps a coarser tile until the finer ones under it have come, so once any tile is shown the tiles cover the
        // structure and the coarse mesh goes; drawing both would show each surface twice.
        const shown = tiles.stats.visible > 0;
        mesh.visible = !shown; tiles.group.visible = shown;
      }
    },
    dispose() {
      for (const { mesh, tiles } of entries) { panel.scene.remove(tiles.group); tiles.dispose(); mesh.visible = true; }
    },
  };
}
