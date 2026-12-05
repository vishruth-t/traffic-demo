import { CONGESTION_CONFIG, INCIDENT_TYPES } from './graph.js';
import { createPresetGraph, getCityMap } from './presetData.js';
import {
  findShortestPath,
  findAlternativeRoute,
  computeNetworkMetrics,
  computeMidRouteFromPosition,
} from './algorithms.js';
import { MapRenderer } from './renderer.js';

const MODE_LABELS = {
  fastest: 'Fastest',
  shortest: 'Shortest',
  eco: 'Eco CO₂',
  emergency: 'Ambulance',
};

const VERTEX_CATEGORIES = [
  'Transit Hub',
  'Healthcare',
  'Innovation',
  'Education',
  'Commercial',
  'Civic Hub',
  'Green Space',
  'Eco Housing',
  'Waterfront',
  'Mobility Hub',
  'Heritage',
  'Intersection',
];

const state = {
  cityId: 'bengaluru',
  scenarioId: 'balanced',
  graph: createPresetGraph('bengaluru', 'balanced'),
  originId: 'n1',
  destinationId: 'n7',
  algorithm: 'dijkstra',
  mode: 'fastest',
  showAltRoute: true,
  showWeights: true,
  liveTraffic: true,
  tool: 'select', // 'select' | 'add-vertex' | 'add-edge' | 'incident'
  selectedVertexId: null,
  selectedEdgeId: null,
  pendingEdgeSourceId: null,
  activeTab: 'inspector',

  // Computed outputs
  primaryRoute: null,
  altRoute: null,
  networkMetrics: null,

  // Active Vehicle / Ambulance Simulation
  activeVehicle: {
    active: false,
    x: 0,
    y: 0,
    fromId: null,
    toId: null,
    edgeId: null,
    progress: 0,
    remainingNodeIds: [],
  },

  // Algorithm Stepper
  algoStepIndex: -1,
  algoPlaying: false,
  algoTimer: null,
  nextVertexCounter: 1,
  nextEdgeCounter: 25,
};

// DOM References
const dom = {
  svg: document.getElementById('cityMapSvg'),
  viewport: document.getElementById('svgViewport'),
  originSelect: document.getElementById('originSelect'),
  destinationSelect: document.getElementById('destinationSelect'),
  cityMapSelect: document.getElementById('cityMapSelect'),
  scenarioSelect: document.getElementById('scenarioSelect'),
  btnSwapEndpoints: document.getElementById('btnSwapEndpoints'),
  modeSelector: document.getElementById('modeSelector'),
  algoSelector: document.getElementById('algoSelector'),
  activeModeTag: document.getElementById('activeModeTag'),
  toggleAltRoute: document.getElementById('toggleAltRoute'),
  routeSummaryBody: document.getElementById('routeSummaryBody'),
  btnDispatchVehicle: document.getElementById('btnDispatchVehicle'),
  btnStopVehicle: document.getElementById('btnStopVehicle'),
  vehicleStatusText: document.getElementById('vehicleStatusText'),

  pillVertices: document.getElementById('pillVertices'),
  pillEdges: document.getElementById('pillEdges'),
  pillDirected: document.getElementById('pillDirected'),
  btnToggleTraffic: document.getElementById('btnToggleTraffic'),
  liveDot: document.getElementById('liveDot'),
  trafficToggleLabel: document.getElementById('trafficToggleLabel'),
  btnResetNetwork: document.getElementById('btnResetNetwork'),

  toolButtons: Array.from(document.querySelectorAll('.tool-btn')),
  toolOptionsBar: document.getElementById('toolOptionsBar'),
  addEdgeOptions: document.getElementById('addEdgeOptions'),
  addVertexOptions: document.getElementById('addVertexOptions'),
  incidentOptions: document.getElementById('incidentOptions'),
  newEdgeDirected: document.getElementById('newEdgeDirected'),
  newEdgeCongestion: document.getElementById('newEdgeCongestion'),
  addEdgeHint: document.getElementById('addEdgeHint'),
  quickIncidentType: document.getElementById('quickIncidentType'),

  btnZoomIn: document.getElementById('btnZoomIn'),
  btnZoomOut: document.getElementById('btnZoomOut'),
  btnFitView: document.getElementById('btnFitView'),
  btnToggleWeights: document.getElementById('btnToggleWeights'),

  teleSdgScore: document.getElementById('teleSdgScore'),
  teleReachability: document.getElementById('teleReachability'),
  teleClosed: document.getElementById('teleClosed'),

  tabButtons: Array.from(document.querySelectorAll('.tab-btn')),
  tabPanes: {
    inspector: document.getElementById('tab-inspector'),
    sdg: document.getElementById('tab-sdg'),
    adjacency: document.getElementById('tab-adjacency'),
  },
  inspectorContent: document.getElementById('inspectorContent'),
  sdgContent: document.getElementById('sdgContent'),
  adjacencyContent: document.getElementById('adjacencyContent'),

  btnAlgoPlay: document.getElementById('btnAlgoPlay'),
  btnAlgoStep: document.getElementById('btnAlgoStep'),
  btnAlgoReset: document.getElementById('btnAlgoReset'),
  stepCounterTag: document.getElementById('stepCounterTag'),
  algoStepDesc: document.getElementById('algoStepDesc'),
  statVisited: document.getElementById('statVisited'),
  statFrontier: document.getElementById('statFrontier'),

  statusToast: document.getElementById('statusToast'),
};

let toastTimer = null;
function showToast(msg) {
  dom.statusToast.textContent = msg;
  dom.statusToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.statusToast.classList.add('hidden');
  }, 2600);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const renderer = new MapRenderer(dom.svg, dom.viewport, {
  getState: () => state,
  onSelectVertex: (vId) => {
    state.selectedVertexId = vId;
    state.selectedEdgeId = null;
    setActiveTab('inspector');
    renderAll({ recomputeMetrics: false });
  },
  onSelectEdge: (eId) => {
    state.selectedEdgeId = eId;
    state.selectedVertexId = null;
    setActiveTab('inspector');
    renderAll({ recomputeMetrics: false });
  },
  onClearSelection: () => {
    state.selectedVertexId = null;
    state.selectedEdgeId = null;
    renderAll({ recomputeMetrics: false });
  },
  onMoveVertex: (vId, x, y) => {
    state.graph.updateVertex(vId, { x, y });
    recomputeRoutesOnly();
    renderer.render(getRenderPayload());
  },
  onAddVertexAt: (x, y) => {
    const num = state.nextVertexCounter++;
    const id = `intersection-${Date.now().toString(36)}-${num}`;
    const name = `Junction ${num}`;
    state.graph.addVertex({
      id,
      name,
      x,
      y,
      category: 'Intersection',
      isGreenHub: false,
    });
    state.selectedVertexId = id;
    state.selectedEdgeId = null;
    syncEndpointSelectors();
    setTool('select');
    setActiveTab('inspector');
    renderAll();
    showToast(`Added "${name}" — use "+ Road" to connect it to the network`);
  },
  onVertexClickAddEdge: (vId) => {
    if (!state.pendingEdgeSourceId) {
      state.pendingEdgeSourceId = vId;
      const v = state.graph.vertices.get(vId);
      dom.addEdgeHint.textContent = `From ${v?.name || vId} → click target`;
      renderer.render(getRenderPayload());
      return;
    }

    if (state.pendingEdgeSourceId === vId) {
      state.pendingEdgeSourceId = null;
      dom.addEdgeHint.textContent = 'Click source intersection';
      renderer.render(getRenderPayload());
      return;
    }

    const fromV = state.graph.vertices.get(state.pendingEdgeSourceId);
    const toV = state.graph.vertices.get(vId);
    const pixelDist = Math.hypot(toV.x - fromV.x, toV.y - fromV.y);
    const estKm = Math.max(0.5, Number((pixelDist / 120).toFixed(1)));
    const edgeNum = state.nextEdgeCounter++;
    const edgeId = `e-${Date.now().toString(36)}-${edgeNum}`;

    state.graph.addEdge({
      id: edgeId,
      from: state.pendingEdgeSourceId,
      to: vId,
      directed: dom.newEdgeDirected.checked,
      name: `New Street ${edgeNum}`,
      distanceKm: estKm,
      speedLimitKmh: 45,
      congestion: dom.newEdgeCongestion.value,
      closed: false,
      ecoCorridor: dom.newEdgeCongestion.value === 'low',
    });

    state.pendingEdgeSourceId = null;
    state.selectedEdgeId = edgeId;
    state.selectedVertexId = null;
    dom.addEdgeHint.textContent = 'Click source intersection';
    setActiveTab('inspector');
    renderAll();
    showToast(`Connected ${fromV.name} and ${toV.name} (${estKm} km)`);
  },
  onToggleIncident: (eId) => {
    const edge = state.graph.edges.get(eId);
    if (!edge) return;
    const nextClosed = !edge.closed;
    const incidentType = dom.quickIncidentType.value || 'Accident';
    state.graph.updateEdge(eId, {
      closed: nextClosed,
      incidentType: nextClosed ? incidentType : null,
    });
    state.selectedEdgeId = eId;
    state.selectedVertexId = null;
    renderAll();
    showToast(
      nextClosed
        ? `Closed "${edge.name}" (${incidentType}) — routes updated`
        : `Reopened "${edge.name}"`
    );
  },
});

function getRenderPayload() {
  const steps = state.primaryRoute?.steps || [];
  const snapshot =
    state.algoStepIndex >= 0 && state.algoStepIndex < steps.length
      ? steps[state.algoStepIndex]
      : null;

  return {
    graph: state.graph,
    originId: state.originId,
    destinationId: state.destinationId,
    primaryRoute: state.primaryRoute,
    altRoute: state.altRoute,
    showAltRoute: state.showAltRoute,
    showWeights: state.showWeights,
    selectedVertexId: state.selectedVertexId,
    selectedEdgeId: state.selectedEdgeId,
    pendingEdgeSourceId: state.pendingEdgeSourceId,
    algoStepSnapshot: snapshot,
    mode: state.mode,
    activeVehicle: state.activeVehicle,
  };
}

function findEdgeBetween(fromId, toId) {
  const entries = state.graph.getOutgoing(fromId, { includeClosed: true });
  const match = entries.find((item) => item.targetId === toId);
  return match ? match.edge : null;
}

function stopVehicleSimulation(silent = true) {
  const wasActive = state.activeVehicle.active;
  state.activeVehicle = {
    active: false,
    x: 0,
    y: 0,
    fromId: null,
    toId: null,
    edgeId: null,
    progress: 0,
    remainingNodeIds: [],
  };
  updateDispatchButtons();
  if (wasActive && !silent) {
    showToast('Vehicle simulation stopped');
  }
}

function updateDispatchButtons() {
  const isAmb = state.mode === 'emergency';
  dom.btnDispatchVehicle.textContent = state.activeVehicle.active
    ? isAmb
      ? 'Ambulance En Route'
      : 'Vehicle En Route'
    : isAmb
    ? 'Dispatch Ambulance'
    : 'Dispatch Vehicle';
  dom.btnDispatchVehicle.className = isAmb
    ? 'btn btn-pink btn-sm'
    : 'btn btn-primary btn-sm';
  dom.btnStopVehicle.classList.toggle('hidden', !state.activeVehicle.active);

  if (state.activeVehicle.active && state.activeVehicle.toId) {
    const nextName = state.graph.vertices.get(state.activeVehicle.toId)?.name || state.activeVehicle.toId;
    dom.vehicleStatusText.textContent = `Heading to ${nextName} — edit any road to test mid-route recalculation.`;
    dom.vehicleStatusText.classList.remove('hidden');
  } else {
    dom.vehicleStatusText.classList.add('hidden');
  }
}

function startVehicleSimulation() {
  recomputeRoutesOnly();
  const route = state.primaryRoute;
  if (!route || !route.found || route.nodeIds.length < 2) {
    showToast('Cannot dispatch: no open route to destination');
    return;
  }

  const fromId = route.nodeIds[0];
  const toId = route.nodeIds[1];
  const fromV = state.graph.vertices.get(fromId);
  const edge = findEdgeBetween(fromId, toId);
  if (!fromV || !edge) return;

  state.activeVehicle = {
    active: true,
    x: fromV.x,
    y: fromV.y,
    fromId,
    toId,
    edgeId: edge.id,
    progress: 0,
    remainingNodeIds: route.nodeIds.slice(1),
  };
  updateDispatchButtons();
  renderer.render(getRenderPayload());
  showToast(
    state.mode === 'emergency'
      ? 'Ambulance dispatched along priority corridor'
      : 'Vehicle dispatched along optimal route'
  );
}

function recalculateActiveVehicleRoute() {
  const v = state.activeVehicle;
  if (!v.active) return;

  const prevSig = `${v.toId}|${v.remainingNodeIds.join('->')}`;
  const mid = computeMidRouteFromPosition(state.graph, v, state.destinationId, {
    algorithm: state.algorithm,
    mode: state.mode,
  });

  if (!mid.found) {
    showToast('No open path from current vehicle position — waiting for road access');
    v.remainingNodeIds = [];
    updateDispatchButtons();
    return;
  }

  if (mid.turnedAround) {
    const prevFrom = v.fromId;
    v.fromId = v.toId;
    v.toId = prevFrom;
    v.progress = 1 - v.progress;
  } else {
    v.toId = mid.nextNodeId;
  }
  v.remainingNodeIds = mid.nodeIds;
  updateDispatchButtons();

  const nextSig = `${v.toId}|${v.remainingNodeIds.join('->')}`;
  if (prevSig !== nextSig) {
    const targetName = state.graph.vertices.get(v.toId)?.name || v.toId;
    showToast(`Mid-route recalculation from exact position → next: ${targetName}`);
  }
}

function tickVehicleSimulation(dtSec) {
  const v = state.activeVehicle;
  if (!v.active || !v.fromId || !v.toId) return;

  const fromV = state.graph.vertices.get(v.fromId);
  const toV = state.graph.vertices.get(v.toId);
  const edge = v.edgeId ? state.graph.edges.get(v.edgeId) : null;

  if (!fromV || !toV) {
    stopVehicleSimulation();
    return;
  }

  // If current segment was closed and we have no valid remaining path, pause smoothly in place
  if (edge && edge.closed && v.remainingNodeIds.length === 0) {
    return;
  }

  const pixelLen = Math.max(20, Math.hypot(toV.x - fromV.x, toV.y - fromV.y));
  const congSpeedFactor =
    !edge || edge.congestion === 'low' ? 1.0 : edge.congestion === 'medium' ? 0.65 : 0.35;
  const ambulanceBoost = state.mode === 'emergency' ? 1.45 : 1.0;
  const pxPerSec = 95 * congSpeedFactor * ambulanceBoost;

  v.progress += (pxPerSec * dtSec) / pixelLen;

  if (v.progress >= 1) {
    v.x = toV.x;
    v.y = toV.y;
    const arrivedId = v.toId;

    // Remove reached node from remainingNodeIds
    if (v.remainingNodeIds[0] === arrivedId) {
      v.remainingNodeIds = v.remainingNodeIds.slice(1);
    }

    if (arrivedId === state.destinationId || v.remainingNodeIds.length === 0) {
      const destName = state.graph.vertices.get(state.destinationId)?.name || state.destinationId;
      stopVehicleSimulation(true);
      renderer.render(getRenderPayload());
      showToast(`Arrived at ${destName}`);
      return;
    }

    const nextId = v.remainingNodeIds[0];
    const nextEdge = findEdgeBetween(arrivedId, nextId);
    if (!nextEdge || nextEdge.closed) {
      // Edge ahead closed right at junction: recalculate immediately
      v.fromId = arrivedId;
      v.toId = nextId;
      v.edgeId = nextEdge ? nextEdge.id : null;
      v.progress = 0;
      recalculateActiveVehicleRoute();
      renderer.render(getRenderPayload());
      return;
    }

    v.fromId = arrivedId;
    v.toId = nextId;
    v.edgeId = nextEdge.id;
    v.progress = 0;
    updateDispatchButtons();
    renderer.render(getRenderPayload());
    return;
  }

  v.x = fromV.x + (toV.x - fromV.x) * v.progress;
  v.y = fromV.y + (toV.y - fromV.y) * v.progress;
  renderer.renderActiveVehicle(v, state.mode === 'emergency');
}

function recomputeRoutesOnly() {
  if (!state.graph.vertices.has(state.originId)) {
    state.originId = state.graph.vertices.keys().next().value || '';
  }
  if (!state.graph.vertices.has(state.destinationId)) {
    const keys = Array.from(state.graph.vertices.keys());
    state.destinationId = keys[keys.length - 1] || '';
  }

  state.primaryRoute = findShortestPath(
    state.graph,
    state.originId,
    state.destinationId,
    {
      algorithm: state.algorithm,
      mode: state.mode,
    }
  );

  state.altRoute = state.showAltRoute
    ? findAlternativeRoute(
        state.graph,
        state.originId,
        state.destinationId,
        state.primaryRoute,
        {
          algorithm: state.algorithm,
          mode: state.mode,
        }
      )
    : null;

  if (state.activeVehicle.active) {
    recalculateActiveVehicleRoute();
  }
}

function renderAll({ recomputeMetrics = true } = {}) {
  recomputeRoutesOnly();
  if (recomputeMetrics || !state.networkMetrics) {
    state.networkMetrics = computeNetworkMetrics(state.graph);
  }

  updateTopSummary();
  renderRouteSummary();
  renderAlgorithmStepper();
  renderInspectorTab();
  renderSdgTab();
  renderAdjacencyTab();
  renderer.render(getRenderPayload());
}

function syncEndpointSelectors() {
  const vertices = Array.from(state.graph.vertices.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const optionsHtml = vertices
    .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}</option>`)
    .join('');

  dom.originSelect.innerHTML = optionsHtml;
  dom.destinationSelect.innerHTML = optionsHtml;

  if (state.graph.vertices.has(state.originId)) {
    dom.originSelect.value = state.originId;
  }
  if (state.graph.vertices.has(state.destinationId)) {
    dom.destinationSelect.value = state.destinationId;
  }
}

function updateTopSummary() {
  const s = state.graph.getSummary();
  dom.pillVertices.textContent = `${s.vertexCount} Vertices`;
  dom.pillEdges.textContent = `${s.edgeCount} Edges`;
  dom.pillDirected.textContent = `${s.directedCount} One-Way`;

  dom.teleSdgScore.textContent = `${state.networkMetrics.sustainabilityScore}/100`;
  dom.teleReachability.textContent = `${state.networkMetrics.reachabilityPct}%`;
  dom.teleClosed.textContent = String(s.closedCount);

  dom.activeModeTag.textContent = MODE_LABELS[state.mode] || 'Fastest';
  dom.activeModeTag.className = state.mode === 'emergency' ? 'tag tag-pink' : 'tag tag-sage';
  updateDispatchButtons();
}

function renderRouteSummary() {
  const p = state.primaryRoute;
  if (!p || !p.found) {
    dom.routeSummaryBody.innerHTML = `
      <div class="route-box route-box-alt">
        <div class="route-box-title">
          <span>No Reachable Route</span>
          <span class="tag tag-pink">Blocked</span>
        </div>
        <p class="helper-text" style="margin:0;">
          Road closures or one-way restrictions currently isolate the destination. Reopen a closed road or add a connecting street.
        </p>
      </div>
    `;
    return;
  }

  const originName = state.graph.vertices.get(state.originId)?.name || state.originId;
  const destName = state.graph.vertices.get(state.destinationId)?.name || state.destinationId;
  const co2SavedPct =
    p.baselineEmissionsGrams > 0
      ? Math.round((p.co2SavedGrams / p.baselineEmissionsGrams) * 100)
      : 0;

  const primaryChips = p.nodeIds
    .map((id) => `<span class="path-chip">${escapeHtml(state.graph.vertices.get(id)?.name || id)}</span>`)
    .join('<span class="path-sep">→</span>');

  let altHtml = '';
  if (state.showAltRoute) {
    if (state.altRoute && state.altRoute.found) {
      const a = state.altRoute;
      const deltaMin = (a.totalTimeMin - p.totalTimeMin).toFixed(1);
      const altChips = a.nodeIds
        .map((id) => `<span class="path-chip">${escapeHtml(state.graph.vertices.get(id)?.name || id)}</span>`)
        .join('<span class="path-sep">→</span>');

      altHtml = `
        <div class="route-box route-box-alt">
          <div class="route-box-title">
            <span>Alternative Route</span>
            <span class="tag tag-pink">+${deltaMin} min</span>
          </div>
          <div class="route-metrics-grid">
            <div class="metric-cell">
              <span>Time</span>
              <strong>${a.totalTimeMin.toFixed(1)} min</strong>
            </div>
            <div class="metric-cell">
              <span>Distance</span>
              <strong>${a.totalDistanceKm.toFixed(1)} km</strong>
            </div>
            <div class="metric-cell">
              <span>CO₂ Est.</span>
              <strong>${Math.round(a.totalEmissionsGrams)} g</strong>
            </div>
          </div>
          <div class="path-chips">${altChips}</div>
        </div>
      `;
    } else {
      altHtml = `
        <div class="route-box">
          <div class="route-box-title">
            <span>Alternative Route</span>
            <span class="tag">Single Corridor</span>
          </div>
          <p class="helper-text" style="margin:0;">
            No distinct backup path available from ${escapeHtml(originName)} to ${escapeHtml(destName)} under current closures.
          </p>
        </div>
      `;
    }
  }

  dom.routeSummaryBody.innerHTML = `
    <div class="route-box route-box-primary">
      <div class="route-box-title">
        <span>Optimal Path (${state.algorithm === 'astar' ? 'A*' : 'Dijkstra'})</span>
        <span class="tag tag-sage">${p.edgeIds.length} hops</span>
      </div>
      <div class="route-metrics-grid">
        <div class="metric-cell">
          <span>Travel Time</span>
          <strong>${p.totalTimeMin.toFixed(1)} min</strong>
        </div>
        <div class="metric-cell">
          <span>Distance</span>
          <strong>${p.totalDistanceKm.toFixed(1)} km</strong>
        </div>
        <div class="metric-cell">
          <span>CO₂ Est.</span>
          <strong>${Math.round(p.totalEmissionsGrams)} g</strong>
        </div>
      </div>
      <div class="path-chips">${primaryChips}</div>
    </div>
    <div class="eco-callout">
      <strong>SDG 11 Impact:</strong> Saves <strong>${Math.round(p.co2SavedGrams)} g CO₂</strong> (${co2SavedPct}% lower than congested baseline).
    </div>
    ${altHtml}
  `;
}

function resetAlgoStepper() {
  stopAlgoPlay();
  state.algoStepIndex = -1;
  renderAlgorithmStepper();
  renderer.render(getRenderPayload());
}

function stopAlgoPlay() {
  state.algoPlaying = false;
  clearInterval(state.algoTimer);
  state.algoTimer = null;
  dom.btnAlgoPlay.textContent = 'Play Trace';
}

function advanceAlgoStep() {
  const steps = state.primaryRoute?.steps || [];
  if (steps.length === 0) return;

  if (state.algoStepIndex < steps.length - 1) {
    state.algoStepIndex++;
    renderAlgorithmStepper();
    renderer.render(getRenderPayload());
  } else {
    stopAlgoPlay();
    showToast('Algorithm trace complete — optimal path found');
  }
}

function renderAlgorithmStepper() {
  const steps = state.primaryRoute?.steps || [];
  const idx = state.algoStepIndex;

  if (idx < 0 || idx >= steps.length) {
    dom.stepCounterTag.textContent = `${steps.length} steps`;
    dom.algoStepDesc.textContent =
      'Step through Dijkstra or A* to observe frontier expansion and edge relaxation.';
    dom.statVisited.textContent = String(state.primaryRoute?.visitedOrder?.length || 0);
    dom.statFrontier.textContent = '0';
    return;
  }

  const step = steps[idx];
  const nodeName = state.graph.vertices.get(step.nodeId)?.name || step.nodeId;
  dom.stepCounterTag.textContent = `${idx + 1} / ${steps.length}`;
  dom.statVisited.textContent = String(step.visited.length);
  dom.statFrontier.textContent = String(step.frontier.length);

  if (step.type === 'visit') {
    dom.algoStepDesc.textContent = `Settled vertex "${nodeName}" (cost ${step.distance.toFixed(2)}).`;
  } else {
    const edge = state.graph.edges.get(step.edgeId);
    const fromName = state.graph.vertices.get(step.fromId)?.name || step.fromId;
    dom.algoStepDesc.textContent = `Relaxed "${edge?.name || 'road'}" (${fromName} → ${nodeName}), updated cost ${step.newDistance.toFixed(2)}.`;
  }
}

function renderInspectorTab() {
  // 1. Selected Vertex Editor
  if (state.selectedVertexId && state.graph.vertices.has(state.selectedVertexId)) {
    const v = state.graph.vertices.get(state.selectedVertexId);
    const connected = [];
    for (const edge of state.graph.edges.values()) {
      if (edge.from === v.id || edge.to === v.id) {
        connected.push(edge);
      }
    }

    const categoryOpts = VERTEX_CATEGORIES.map(
      (cat) => `<option value="${escapeHtml(cat)}" ${v.category === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
    ).join('');

    const edgeRows = connected
      .map((edge) => {
        const otherId = edge.from === v.id ? edge.to : edge.from;
        const other = state.graph.vertices.get(otherId);
        const dirSymbol = edge.directed ? (edge.from === v.id ? '→' : '←') : '↔';
        return `
          <button type="button" class="list-item-btn" data-jump-edge="${escapeHtml(edge.id)}">
            <span>${escapeHtml(edge.name)} (${dirSymbol} ${escapeHtml(other?.name || otherId)})</span>
            <span class="tag ${edge.closed ? 'tag-pink' : ''}">${edge.closed ? 'Closed' : `${edge.distanceKm} km`}</span>
          </button>
        `;
      })
      .join('');

    dom.inspectorContent.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-header">
          <div>
            <h3>${escapeHtml(v.name)}</h3>
            <div class="inspector-sub">Vertex · ${escapeHtml(v.category)}</div>
          </div>
          <span class="tag ${v.isGreenHub ? 'tag-sage' : ''}">${v.isGreenHub ? 'Green Hub' : 'Node'}</span>
        </div>

        <div class="btn-row">
          <button type="button" class="btn btn-soft btn-sm" id="btnSetOrigin">Set as Origin (A)</button>
          <button type="button" class="btn btn-pink btn-sm" id="btnSetDest">Set as Dest (B)</button>
        </div>

        <div class="field">
          <label for="editVertexName">Intersection / Landmark Name</label>
          <input type="text" id="editVertexName" value="${escapeHtml(v.name)}" />
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="editVertexCategory">District Role</label>
            <select id="editVertexCategory">${categoryOpts}</select>
          </div>
          <div class="field" style="justify-content:end;">
            <label class="inline-check" style="padding:7px 0;">
              <input type="checkbox" id="editVertexGreen" ${v.isGreenHub ? 'checked' : ''} />
              <span>Green Mobility Hub</span>
            </label>
          </div>
        </div>

        <div>
          <div class="control-label" style="margin-bottom:6px;">Connected Roads (${connected.length})</div>
          <div class="list-stack">${edgeRows || '<p class="helper-text">No connected roads yet.</p>'}</div>
        </div>

        <button type="button" class="btn btn-pink btn-sm" id="btnDeleteVertex" ${state.graph.vertices.size <= 2 ? 'disabled' : ''}>
          Delete Intersection
        </button>
      </div>
    `;

    document.getElementById('btnSetOrigin').addEventListener('click', () => {
      state.originId = v.id;
      dom.originSelect.value = v.id;
      resetAlgoStepper();
      renderAll({ recomputeMetrics: false });
      showToast(`Origin set to ${v.name}`);
    });
    document.getElementById('btnSetDest').addEventListener('click', () => {
      state.destinationId = v.id;
      dom.destinationSelect.value = v.id;
      resetAlgoStepper();
      renderAll({ recomputeMetrics: false });
      showToast(`Destination set to ${v.name}`);
    });
    document.getElementById('editVertexName').addEventListener('input', (e) => {
      state.graph.updateVertex(v.id, { name: e.target.value.trim() || v.name });
      syncEndpointSelectors();
      renderRouteSummary();
      renderAdjacencyTab();
      renderer.render(getRenderPayload());
    });
    document.getElementById('editVertexCategory').addEventListener('change', (e) => {
      state.graph.updateVertex(v.id, { category: e.target.value });
      renderInspectorTab();
    });
    document.getElementById('editVertexGreen').addEventListener('change', (e) => {
      state.graph.updateVertex(v.id, { isGreenHub: e.target.checked });
      renderer.render(getRenderPayload());
    });
    document.getElementById('btnDeleteVertex').addEventListener('click', () => {
      if (state.graph.vertices.size <= 2) return;
      state.graph.removeVertex(v.id);
      state.selectedVertexId = null;
      syncEndpointSelectors();
      resetAlgoStepper();
      renderAll();
      showToast(`Removed intersection "${v.name}"`);
    });
    for (const btn of dom.inspectorContent.querySelectorAll('[data-jump-edge]')) {
      btn.addEventListener('click', () => {
        state.selectedEdgeId = btn.getAttribute('data-jump-edge');
        state.selectedVertexId = null;
        renderAll({ recomputeMetrics: false });
      });
    }
    return;
  }

  // 2. Selected Edge Editor
  if (state.selectedEdgeId && state.graph.edges.has(state.selectedEdgeId)) {
    const e = state.graph.edges.get(state.selectedEdgeId);
    const fromName = state.graph.vertices.get(e.from)?.name || e.from;
    const toName = state.graph.vertices.get(e.to)?.name || e.to;
    const m = state.graph.getEdgeMetrics(e);

    const incidentOpts = INCIDENT_TYPES.map(
      (t) => `<option value="${t}" ${e.incidentType === t ? 'selected' : ''}>${t}</option>`
    ).join('');

    dom.inspectorContent.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-header">
          <div>
            <h3>${escapeHtml(e.name)}</h3>
            <div class="inspector-sub">${escapeHtml(fromName)} ${e.directed ? '→' : '↔'} ${escapeHtml(toName)}</div>
          </div>
          <span class="tag ${e.closed ? 'tag-pink' : 'tag-sage'}">${e.closed ? 'Closed' : `${m.travelTimeMin.toFixed(1)} min`}</span>
        </div>

        <div class="field">
          <label for="editEdgeName">Road Name</label>
          <input type="text" id="editEdgeName" value="${escapeHtml(e.name)}" />
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="editEdgeDist">Distance (km)</label>
            <input type="number" id="editEdgeDist" min="0.2" max="20" step="0.1" value="${e.distanceKm}" />
          </div>
          <div class="field">
            <label for="editEdgeSpeed">Speed (km/h)</label>
            <input type="number" id="editEdgeSpeed" min="15" max="110" step="5" value="${e.speedLimitKmh}" />
          </div>
        </div>

        <div class="control-group" style="margin-top:0;">
          <span class="control-label">Congestion Level</span>
          <div class="segmented" style="grid-template-columns: repeat(3, 1fr);">
            <button type="button" class="seg-btn ${e.congestion === 'low' ? 'active' : ''}" data-set-cong="low">Low</button>
            <button type="button" class="seg-btn ${e.congestion === 'medium' ? 'active' : ''}" data-set-cong="medium">Medium</button>
            <button type="button" class="seg-btn seg-btn-pink ${e.congestion === 'high' ? 'active' : ''}" data-set-cong="high">High</button>
          </div>
        </div>

        <div class="form-grid-2">
          <label class="inline-check">
            <input type="checkbox" id="editEdgeDirected" ${e.directed ? 'checked' : ''} />
            <span>One-Way Street</span>
          </label>
          <label class="inline-check">
            <input type="checkbox" id="editEdgeEco" ${e.ecoCorridor ? 'checked' : ''} />
            <span>Eco Corridor</span>
          </label>
        </div>

        ${
          e.directed
            ? `<button type="button" class="btn btn-soft btn-sm" id="btnReverseEdge">⇄ Reverse One-Way Direction</button>`
            : ''
        }

        <div class="incident-panel">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:12px;color:#7D4A51;">Road Closure &amp; Incident</strong>
            <label class="inline-check">
              <input type="checkbox" id="editEdgeClosed" ${e.closed ? 'checked' : ''} />
              <span>Closed</span>
            </label>
          </div>
          <div class="field">
            <label for="editEdgeIncident">Incident Type</label>
            <select id="editEdgeIncident">${incidentOpts}</select>
          </div>
        </div>

        <button type="button" class="btn btn-ghost btn-sm" id="btnDeleteEdge">Delete Road</button>
      </div>
    `;

    document.getElementById('editEdgeName').addEventListener('input', (ev) => {
      state.graph.updateEdge(e.id, { name: ev.target.value.trim() || e.name });
      renderAdjacencyTab();
    });
    document.getElementById('editEdgeDist').addEventListener('change', (ev) => {
      state.graph.updateEdge(e.id, { distanceKm: parseFloat(ev.target.value) || e.distanceKm });
      resetAlgoStepper();
      renderAll();
    });
    document.getElementById('editEdgeSpeed').addEventListener('change', (ev) => {
      state.graph.updateEdge(e.id, { speedLimitKmh: parseFloat(ev.target.value) || e.speedLimitKmh });
      resetAlgoStepper();
      renderAll();
    });
    for (const btn of dom.inspectorContent.querySelectorAll('[data-set-cong]')) {
      btn.addEventListener('click', () => {
        state.graph.updateEdge(e.id, { congestion: btn.getAttribute('data-set-cong') });
        resetAlgoStepper();
        renderAll();
      });
    }
    document.getElementById('editEdgeDirected').addEventListener('change', (ev) => {
      state.graph.updateEdge(e.id, { directed: ev.target.checked });
      resetAlgoStepper();
      renderAll();
    });
    document.getElementById('editEdgeEco').addEventListener('change', (ev) => {
      state.graph.updateEdge(e.id, { ecoCorridor: ev.target.checked });
      resetAlgoStepper();
      renderAll();
    });
    const revBtn = document.getElementById('btnReverseEdge');
    if (revBtn) {
      revBtn.addEventListener('click', () => {
        state.graph.reverseEdge(e.id);
        resetAlgoStepper();
        renderAll();
        showToast(`Reversed direction on ${e.name}`);
      });
    }
    document.getElementById('editEdgeClosed').addEventListener('change', (ev) => {
      const incidentType = document.getElementById('editEdgeIncident').value;
      state.graph.updateEdge(e.id, { closed: ev.target.checked, incidentType });
      resetAlgoStepper();
      renderAll();
      showToast(ev.target.checked ? `Closed ${e.name} (${incidentType})` : `Reopened ${e.name}`);
    });
    document.getElementById('editEdgeIncident').addEventListener('change', (ev) => {
      state.graph.updateEdge(e.id, { incidentType: ev.target.value, closed: true });
      resetAlgoStepper();
      renderAll();
    });
    document.getElementById('btnDeleteEdge').addEventListener('click', () => {
      state.graph.removeEdge(e.id);
      state.selectedEdgeId = null;
      resetAlgoStepper();
      renderAll();
      showToast(`Deleted road "${e.name}"`);
    });
    return;
  }

  // 3. Default Unselected Overview
  dom.inspectorContent.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-header">
        <div>
          <h3>City Network Guide</h3>
          <div class="inspector-sub">Click any vertex or road on the map</div>
        </div>
        <span class="tag tag-sage">Interactive</span>
      </div>

      <p class="helper-text" style="margin:0;">
        • <strong>Click a vertex</strong> to rename it, drag it to reshape the city, or assign it as Origin (A) / Destination (B).
      </p>
      <p class="helper-text" style="margin:0;">
        • <strong>Click a road</strong> to adjust congestion (Low / Medium / High), toggle One-Way direction, or close it due to an Accident, Construction, or Roadblock.
      </p>
      <p class="helper-text" style="margin:0;">
        • Use <strong>+ Intersection</strong> or <strong>+ Road</strong> on the map toolbar to expand the urban graph dynamically.
      </p>

      <div class="control-group" style="margin-top:4px;">
        <span class="control-label">Quick Disruption Tests</span>
        <button type="button" class="btn btn-pink btn-sm" id="btnSimulateIncident">
          ✕ Trigger Incident on Active Route
        </button>
        <button type="button" class="btn btn-soft btn-sm" id="btnClearIncidents">
          ✓ Clear All Road Closures
        </button>
      </div>
    </div>
  `;

  document.getElementById('btnSimulateIncident').addEventListener('click', () => {
    const activeIds = state.primaryRoute?.found ? state.primaryRoute.edgeIds : [];
    const pool = activeIds.length > 0 ? activeIds : Array.from(state.graph.edges.keys());
    const openPool = pool.filter((id) => !state.graph.edges.get(id)?.closed);
    if (openPool.length === 0) {
      showToast('No open roads available for an incident');
      return;
    }
    const targetId = openPool[Math.floor(openPool.length / 2)];
    const incident = INCIDENT_TYPES[Math.floor(Math.random() * INCIDENT_TYPES.length)];
    state.graph.updateEdge(targetId, { closed: true, incidentType: incident });
    state.selectedEdgeId = targetId;
    resetAlgoStepper();
    renderAll();
    const edge = state.graph.edges.get(targetId);
    showToast(`${incident} reported on "${edge.name}" — rerouting traffic`);
  });

  document.getElementById('btnClearIncidents').addEventListener('click', () => {
    let cleared = 0;
    for (const edge of state.graph.edges.values()) {
      if (edge.closed) {
        state.graph.updateEdge(edge.id, { closed: false, incidentType: null });
        cleared++;
      }
    }
    resetAlgoStepper();
    renderAll();
    showToast(cleared > 0 ? `Reopened ${cleared} closed road(s)` : 'All roads are already open');
  });
}

function renderSdgTab() {
  const m = state.networkMetrics;
  const bottlenecksHtml = m.bottlenecks
    .map(
      ({ edge, load }) => `
      <button type="button" class="list-item-btn" data-select-bottleneck="${escapeHtml(edge.id)}">
        <div>
          <strong style="font-size:12px;">${escapeHtml(edge.name)}</strong>
          <div style="font-size:11px;color:var(--text-muted);">${load} shortest-path corridors</div>
        </div>
        <span class="tag ${edge.congestion === 'high' ? 'tag-pink' : 'tag-sage'}">${CONGESTION_CONFIG[edge.congestion].label}</span>
      </button>
    `
    )
    .join('');

  dom.sdgContent.innerHTML = `
    <div class="score-banner">
      <div class="score-row">
        <div>
          <div class="control-label">SDG 11 Mobility Index</div>
          <div class="inspector-sub">Clean transit, low idling &amp; resilience</div>
        </div>
        <div class="score-big">${m.sustainabilityScore}<span style="font-size:13px;font-weight:500;">/100</span></div>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${m.sustainabilityScore}%"></div>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-card">
        <span>Reachability</span>
        <strong>${m.reachabilityPct}%</strong>
      </div>
      <div class="stat-card">
        <span>Avg City Trip</span>
        <strong>${m.avgNetworkTripMin.toFixed(1)} min</strong>
      </div>
      <div class="stat-card">
        <span>Eco Corridors</span>
        <strong>${m.ecoCorridorCount} active</strong>
      </div>
      <div class="stat-card">
        <span>High Congestion</span>
        <strong>${m.summary.congestionCounts.high} roads</strong>
      </div>
    </div>

    <div class="control-label" style="margin-bottom:6px;">Top Arterial Bottlenecks</div>
    <div class="list-stack">
      ${bottlenecksHtml || '<p class="helper-text">No bottlenecks detected.</p>'}
    </div>
  `;

  for (const btn of dom.sdgContent.querySelectorAll('[data-select-bottleneck]')) {
    btn.addEventListener('click', () => {
      state.selectedEdgeId = btn.getAttribute('data-select-bottleneck');
      state.selectedVertexId = null;
      setActiveTab('inspector');
      renderAll({ recomputeMetrics: false });
    });
  }
}

function renderAdjacencyTab() {
  const vertices = Array.from(state.graph.vertices.values());
  const cards = vertices
    .map((v) => {
      const entries = state.graph.adjacency.get(v.id) || [];
      const rows = entries
        .map(({ edgeId, targetId }) => {
          const edge = state.graph.edges.get(edgeId);
          const target = state.graph.vertices.get(targetId);
          if (!edge || !target) return '';
          const w = state.graph.getEdgeWeight(edge, state.mode);
          const wText = Number.isFinite(w)
            ? state.mode === 'eco'
              ? `${Math.round(w)}g`
              : state.mode === 'shortest'
              ? `${w.toFixed(1)}km`
              : `${w.toFixed(1)}m`
            : 'CLOSED';
          const arrow = edge.directed ? '→' : '↔';
          return `<div class="${edge.closed ? 'adj-edge-closed' : ''}">${arrow} ${escapeHtml(target.name)} [${escapeHtml(edge.name)}: ${wText}]</div>`;
        })
        .join('');

      return `
        <div class="adj-card">
          <div class="adj-head">
            <span>${escapeHtml(v.name)}</span>
            <span class="tag">${entries.length}</span>
          </div>
          <div class="adj-edges">${rows || '<div>(isolated)</div>'}</div>
        </div>
      `;
    })
    .join('');

  dom.adjacencyContent.innerHTML = `
    <p class="helper-text" style="margin-bottom:9px;">
      Live weighted adjacency list (<code>|V|=${state.graph.vertices.size}</code>, <code>|E|=${state.graph.edges.size}</code>) under <strong>${escapeHtml(MODE_LABELS[state.mode])}</strong> weights.
    </p>
    ${cards}
  `;
}

function setTool(toolName) {
  state.tool = toolName;
  state.pendingEdgeSourceId = null;
  dom.addEdgeHint.textContent = 'Click source intersection';

  for (const btn of dom.toolButtons) {
    btn.classList.toggle('active', btn.getAttribute('data-tool') === toolName);
  }

  dom.viewport.classList.remove('mode-add-vertex', 'mode-add-edge', 'mode-incident');
  if (toolName !== 'select') {
    dom.viewport.classList.add(`mode-${toolName}`);
  }

  dom.addVertexOptions.classList.toggle('hidden', toolName !== 'add-vertex');
  dom.addEdgeOptions.classList.toggle('hidden', toolName !== 'add-edge');
  dom.incidentOptions.classList.toggle('hidden', toolName !== 'incident');
  dom.toolOptionsBar.classList.toggle('hidden', toolName === 'select');

  renderer.render(getRenderPayload());
}

function setActiveTab(tabName) {
  state.activeTab = tabName;
  for (const btn of dom.tabButtons) {
    const active = btn.getAttribute('data-tab') === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const [name, pane] of Object.entries(dom.tabPanes)) {
    pane.classList.toggle('active', name === tabName);
  }
}

function syncScenarioSelector() {
  const city = getCityMap(state.cityId);
  const scenarios = Object.values(city.scenarios);
  dom.scenarioSelect.innerHTML = scenarios
    .map((sc) => `<option value="${escapeHtml(sc.id)}">${escapeHtml(sc.label)}</option>`)
    .join('');
  if (city.scenarios[state.scenarioId]) {
    dom.scenarioSelect.value = state.scenarioId;
  }
}

function loadCityMap(cityId) {
  stopVehicleSimulation(true);
  const city = getCityMap(cityId);
  state.cityId = city.id;
  dom.cityMapSelect.value = city.id;
  const firstScenarioId = Object.keys(city.scenarios)[0] || 'balanced';
  state.scenarioId = firstScenarioId;
  syncScenarioSelector();
  renderer.resetView();
  loadScenario(firstScenarioId);
}

function loadScenario(scenarioId) {
  stopVehicleSimulation(true);
  const city = getCityMap(state.cityId);
  const scenario = city.scenarios[scenarioId] || Object.values(city.scenarios)[0];
  state.scenarioId = scenario.id;
  dom.scenarioSelect.value = scenario.id;
  state.graph = createPresetGraph(state.cityId, scenario.id);
  state.originId = scenario.origin;
  state.destinationId = scenario.destination;
  state.mode = scenario.mode;
  state.selectedVertexId = null;
  state.selectedEdgeId = null;

  for (const btn of dom.modeSelector.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === state.mode);
  }

  syncEndpointSelectors();
  resetAlgoStepper();
  renderAll();
  showToast(`${city.label} · ${scenario.label}: ${scenario.description}`);
}

function bindUI() {
  dom.cityMapSelect.addEventListener('change', (e) => {
    loadCityMap(e.target.value);
  });

  dom.scenarioSelect.addEventListener('change', (e) => {
    loadScenario(e.target.value);
  });

  dom.btnResetNetwork.addEventListener('click', () => {
    loadCityMap(state.cityId);
  });

  dom.btnDispatchVehicle.addEventListener('click', () => {
    if (state.activeVehicle.active) {
      recalculateActiveVehicleRoute();
      renderer.render(getRenderPayload());
    } else {
      startVehicleSimulation();
    }
  });

  dom.btnStopVehicle.addEventListener('click', () => {
    stopVehicleSimulation(false);
    renderer.render(getRenderPayload());
  });

  dom.originSelect.addEventListener('change', (e) => {
    stopVehicleSimulation(true);
    state.originId = e.target.value;
    resetAlgoStepper();
    renderAll({ recomputeMetrics: false });
  });

  dom.destinationSelect.addEventListener('change', (e) => {
    state.destinationId = e.target.value;
    resetAlgoStepper();
    renderAll({ recomputeMetrics: false });
  });

  dom.btnSwapEndpoints.addEventListener('click', () => {
    stopVehicleSimulation(true);
    const prev = state.originId;
    state.originId = state.destinationId;
    state.destinationId = prev;
    dom.originSelect.value = state.originId;
    dom.destinationSelect.value = state.destinationId;
    resetAlgoStepper();
    renderAll({ recomputeMetrics: false });
  });

  for (const btn of dom.modeSelector.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      state.mode = btn.getAttribute('data-mode');
      for (const b of dom.modeSelector.querySelectorAll('.seg-btn')) {
        b.classList.toggle('active', b === btn);
      }
      resetAlgoStepper();
      renderAll({ recomputeMetrics: false });
    });
  }

  for (const btn of dom.algoSelector.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      state.algorithm = btn.getAttribute('data-algo');
      for (const b of dom.algoSelector.querySelectorAll('.seg-btn')) {
        b.classList.toggle('active', b === btn);
      }
      resetAlgoStepper();
      renderAll({ recomputeMetrics: false });
    });
  }

  dom.toggleAltRoute.addEventListener('change', (e) => {
    state.showAltRoute = e.target.checked;
    renderAll({ recomputeMetrics: false });
  });

  dom.btnToggleTraffic.addEventListener('click', () => {
    state.liveTraffic = !state.liveTraffic;
    dom.liveDot.classList.toggle('paused', !state.liveTraffic);
    dom.trafficToggleLabel.textContent = state.liveTraffic ? 'Live Flow: On' : 'Live Flow: Off';
  });

  for (const btn of dom.toolButtons) {
    btn.addEventListener('click', () => {
      setTool(btn.getAttribute('data-tool'));
    });
  }

  dom.btnZoomIn.addEventListener('click', () => renderer.zoomBy(1.15));
  dom.btnZoomOut.addEventListener('click', () => renderer.zoomBy(0.87));
  dom.btnFitView.addEventListener('click', () => renderer.resetView());
  dom.btnToggleWeights.addEventListener('click', () => {
    state.showWeights = !state.showWeights;
    dom.btnToggleWeights.classList.toggle('active', state.showWeights);
    renderer.render(getRenderPayload());
  });

  for (const btn of dom.tabButtons) {
    btn.addEventListener('click', () => {
      setActiveTab(btn.getAttribute('data-tab'));
    });
  }

  dom.btnAlgoStep.addEventListener('click', () => {
    stopAlgoPlay();
    advanceAlgoStep();
  });

  dom.btnAlgoPlay.addEventListener('click', () => {
    if (state.algoPlaying) {
      stopAlgoPlay();
      return;
    }
    const steps = state.primaryRoute?.steps || [];
    if (steps.length === 0) return;
    if (state.algoStepIndex >= steps.length - 1) {
      state.algoStepIndex = -1;
    }
    state.algoPlaying = true;
    dom.btnAlgoPlay.textContent = 'Pause Trace';
    advanceAlgoStep();
    state.algoTimer = setInterval(advanceAlgoStep, 480);
  });

  dom.btnAlgoReset.addEventListener('click', resetAlgoStepper);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      setTool('select');
      state.selectedEdgeId = null;
      state.selectedVertexId = null;
      renderAll({ recomputeMetrics: false });
    }
  });
}

// Animation Loop
let lastTs = performance.now();
function animationFrame(now) {
  const dt = Math.min(0.05, (now - lastTs) / 1000);
  lastTs = now;
  renderer.tickAnimation(dt, state.liveTraffic);
  tickVehicleSimulation(dt);
  requestAnimationFrame(animationFrame);
}

// Boot
syncScenarioSelector();
syncEndpointSelectors();
bindUI();
renderAll();
requestAnimationFrame(animationFrame);
