/** The 3D state in one object, so a pin or slider recolours what is loaded instead of decoding it again, and re-renders reuse one WebGL context. */
/** What the reader has chosen in the 3D view, as it is before they choose anything: kept across re-renders, started over for a new report. */
function blankSceneState() {
  return { objectId: null, colourBy: 'entity', metric: null, entities: null,
           explode: 0, gap: null, maxGap: null,
           // The chart the viewer explains (see pinToViewer) and the two sliders that show how the 3D feeds it.
           explain: null, wedgePaused: null, pinnedIndex: 0, threshold: null, wedge: null, t: 0,
           groupAt: null,
           // One instance a chart's dot picked out ({object, entity, label}); everything else in that object is faint.
           focus: null,
           // The distance in µm each structure's connected-or-not chart is set to, written by that chart and read by the viewer.
           connectGaps: {},
           // What the reader set on the viewer's own controls: each structure's opacity (1 where unset), the colour map a metric is drawn on,
           // and whether the cell turns by itself. A chart's "Show in 3D" sets some of these; none is reset by a repaint.
           opacity: {}, colormap: 'cool', spin: false };
}

var scene = {
  state: blankSceneState(),
  // The viewer tab beside the charts, and the structure whose instances are browsed.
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
  var kept = scene.state;
  scene.state = blankSceneState();
  scene.state.colormap = kept.colormap; scene.state.spin = kept.spin;     // how the reader likes to look, not what they chose of this report
  scene.cache = blankGeometryCache();
  scene.framedFor = null;
}
