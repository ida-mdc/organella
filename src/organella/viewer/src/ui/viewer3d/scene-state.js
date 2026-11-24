// ── what the 3D view keeps between renders ─────────────────────────────────────
/**
 * One object holds all of it, so pinning a chart, letting go of it, or moving a slider recolours what is already loaded
 * instead of reading and decoding it again, and a re-render hands the same WebGL context on (a new one is one the browser
 * will later drop).
 */
var scene = {
  // What the reader last chose, kept across re-renders so changing a filter does not reset the view to the first object
  // with structure colouring.
  state: { objectId: null, colourBy: 'entity', metric: null, entities: null,
           explode: 0, gap: null, maxGap: null,
           // The chart the viewer is explaining, if any (see pinToViewer), and the two things a reader can slide to see
           // how the 3D feeds that chart.
           explain: null, wedgePaused: null, pinnedIndex: 0, threshold: null, wedge: null, t: 0,
           groupAt: null },
  // The tab of the viewer beside the charts, and the structure whose instances are browsed.
  dock: { tab: 'scene', entity: null, followed: null, drawn: null },
  holder: null,                  // the stage and its canvas
  cache: blankGeometryCache(),   // one object's decoded structures by name
  framedFor: null,               // the object the camera was last framed on
  run: 0,                        // which call of renderScene is the current one
  stage: null,                   // the object view's stage
  ctx: null                      // the pieces of the scene being drawn (see sceneBegin)
};

function blankGeometryCache() { return { key: null, summary: null, byEntity: new Map() }; }

/** A report was opened: what was decoded and framed belongs to the one before. */
function sceneReset() {
  scene.cache = blankGeometryCache();
  scene.framedFor = null;
}
