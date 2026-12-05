import { CONGESTION_CONFIG } from './graph.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VERTEX_RADIUS = 16;

function svgEl(tag, attrs = {}, textContent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) {
      el.setAttribute(k, String(v));
    }
  }
  if (textContent !== null) {
    el.textContent = textContent;
  }
  return el;
}

/**
 * Compute trimmed segment endpoints so arrowheads stop cleanly at vertex boundaries.
 */
function trimmedSegment(a, b, startTrim = 0, endTrim = 0) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return {
    x1: a.x + ux * startTrim,
    y1: a.y + uy * startTrim,
    x2: b.x - ux * endTrim,
    y2: b.y - uy * endTrim,
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
    ux,
    uy,
    len,
  };
}

export class MapRenderer {
  constructor(svgElement, viewportElement, callbacks) {
    this.svg = svgElement;
    this.viewport = viewportElement;
    this.callbacks = callbacks;

    this.cameraGroup = svgElement.querySelector('#mapCameraGroup');
    this.layers = {
      underlay: svgElement.querySelector('#layerRoutesUnderlay'),
      edges: svgElement.querySelector('#layerEdges'),
      flowMarkers: svgElement.querySelector('#layerFlowMarkers'),
      routeOverlays: svgElement.querySelector('#layerRouteOverlays'),
      edgeLabels: svgElement.querySelector('#layerEdgeLabels'),
      incidentBadges: svgElement.querySelector('#layerIncidentBadges'),
      algoOverlay: svgElement.querySelector('#layerAlgoOverlay'),
      vertices: svgElement.querySelector('#layerVertices'),
      activeVehicle: svgElement.querySelector('#layerActiveVehicle'),
    };

    // Camera state (pan & zoom)
    this.camera = { x: 0, y: 0, scale: 1 };

    // Interaction state
    this.draggingVertexId = null;
    this.dragMoved = false;
    this.dragStartClient = null;
    this.isPanning = false;
    this.panStart = null;
    this.pendingEdgeSourceId = null;
    this.pointerSvgPos = null;

    // Animated particle elements
    this.highFlowItems = [];
    this.commuterItems = [];

    this._bindPointerEvents();
  }

  /**
   * Convert pointer client coordinates to map SVG coordinates (accounting for pan/zoom).
   */
  clientToMapCoords(clientX, clientY) {
    const pt = this.svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return { x: 520, y: 330 };
    const svgPt = pt.matrixTransform(ctm.inverse());
    return {
      x: (svgPt.x - this.camera.x) / this.camera.scale,
      y: (svgPt.y - this.camera.y) / this.camera.scale,
    };
  }

  applyCamera() {
    this.cameraGroup.setAttribute(
      'transform',
      `translate(${this.camera.x.toFixed(2)} ${this.camera.y.toFixed(2)}) scale(${this.camera.scale.toFixed(3)})`
    );
  }

  zoomBy(factor) {
    const centerX = 520;
    const centerY = 330;
    const nextScale = Math.max(0.65, Math.min(2.1, this.camera.scale * factor));
    const ratio = nextScale / this.camera.scale;
    this.camera.x = centerX - (centerX - this.camera.x) * ratio;
    this.camera.y = centerY - (centerY - this.camera.y) * ratio;
    this.camera.scale = nextScale;
    this.applyCamera();
  }

  resetView() {
    this.camera = { x: 0, y: 0, scale: 1 };
    this.applyCamera();
  }

  _bindPointerEvents() {
    this.svg.addEventListener('pointerdown', (e) => {
      const state = this.callbacks.getState();
      const vertexTarget = e.target.closest('.vertex-group');
      const edgeTarget = e.target.closest('[data-edge-id]');

      if (state.tool === 'add-vertex' && !vertexTarget && !edgeTarget) {
        const pos = this.clientToMapCoords(e.clientX, e.clientY);
        this.callbacks.onAddVertexAt(Math.round(pos.x), Math.round(pos.y));
        return;
      }

      if (vertexTarget) {
        const vId = vertexTarget.getAttribute('data-vertex-id');
        if (state.tool === 'select') {
          this.draggingVertexId = vId;
          this.dragMoved = false;
          this.dragStartClient = { x: e.clientX, y: e.clientY };
          this.svg.setPointerCapture(e.pointerId);
        } else if (state.tool === 'add-edge') {
          this.callbacks.onVertexClickAddEdge(vId);
        }
        return;
      }

      if (edgeTarget) {
        const eId = edgeTarget.getAttribute('data-edge-id');
        if (state.tool === 'incident') {
          this.callbacks.onToggleIncident(eId);
        } else if (state.tool === 'select') {
          this.callbacks.onSelectEdge(eId);
        }
        return;
      }

      // Background pan in select mode
      if (state.tool === 'select') {
        this.isPanning = true;
        this.dragMoved = false;
        this.panStart = {
          clientX: e.clientX,
          clientY: e.clientY,
          camX: this.camera.x,
          camY: this.camera.y,
        };
        this.viewport.classList.add('is-panning');
        this.svg.setPointerCapture(e.pointerId);
      }
    });

    this.svg.addEventListener('pointermove', (e) => {
      const pos = this.clientToMapCoords(e.clientX, e.clientY);
      this.pointerSvgPos = pos;

      if (this.draggingVertexId) {
        const dist = Math.hypot(
          e.clientX - this.dragStartClient.x,
          e.clientY - this.dragStartClient.y
        );
        if (dist > 4) {
          this.dragMoved = true;
          const clampedX = Math.max(45, Math.min(995, Math.round(pos.x)));
          const clampedY = Math.max(45, Math.min(615, Math.round(pos.y)));
          this.callbacks.onMoveVertex(this.draggingVertexId, clampedX, clampedY);
        }
        return;
      }

      if (this.isPanning && this.panStart) {
        const dx = e.clientX - this.panStart.clientX;
        const dy = e.clientY - this.panStart.clientY;
        if (Math.hypot(dx, dy) > 3) {
          this.dragMoved = true;
        }
        // Convert screen delta to viewBox delta
        const rect = this.svg.getBoundingClientRect();
        const scaleX = 1040 / Math.max(1, rect.width);
        const scaleY = 660 / Math.max(1, rect.height);
        this.camera.x = this.panStart.camX + dx * scaleX;
        this.camera.y = this.panStart.camY + dy * scaleY;
        this.applyCamera();
      }
    });

    this.svg.addEventListener('pointerup', (e) => {
      if (this.draggingVertexId) {
        const vId = this.draggingVertexId;
        const moved = this.dragMoved;
        this.draggingVertexId = null;
        this.dragStartClient = null;
        if (this.svg.hasPointerCapture(e.pointerId)) {
          this.svg.releasePointerCapture(e.pointerId);
        }
        if (!moved) {
          this.callbacks.onSelectVertex(vId);
        }
        return;
      }

      if (this.isPanning) {
        const moved = this.dragMoved;
        this.isPanning = false;
        this.panStart = null;
        this.viewport.classList.remove('is-panning');
        if (this.svg.hasPointerCapture(e.pointerId)) {
          this.svg.releasePointerCapture(e.pointerId);
        }
        if (!moved) {
          this.callbacks.onClearSelection();
        }
      }
    });

    this.svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.09 : 0.92;
        this.zoomBy(factor);
      },
      { passive: false }
    );
  }

  /**
   * Render full graph scene.
   */
  render(state) {
    const {
      graph,
      originId,
      destinationId,
      primaryRoute,
      altRoute,
      showAltRoute,
      showWeights,
      selectedVertexId,
      selectedEdgeId,
      pendingEdgeSourceId,
      algoStepSnapshot,
      mode,
      activeVehicle,
    } = state;

    for (const layer of Object.values(this.layers)) {
      layer.innerHTML = '';
    }
    this.highFlowItems = [];
    this.commuterItems = [];

    const primaryEdgeSet = new Set(primaryRoute?.found ? primaryRoute.edgeIds : []);
    const altEdgeSet = new Set(showAltRoute && altRoute?.found ? altRoute.edgeIds : []);

    // 1. Render edges (hit targets + base strokes + directional arrowheads)
    for (const edge of graph.edges.values()) {
      const vFrom = graph.vertices.get(edge.from);
      const vTo = graph.vertices.get(edge.to);
      if (!vFrom || !vTo) continue;

      const endTrim = edge.directed ? VERTEX_RADIUS + 5 : VERTEX_RADIUS;
      const startTrim = VERTEX_RADIUS;
      const seg = trimmedSegment(vFrom, vTo, startTrim, endTrim);
      const fullMid = {
        x: (vFrom.x + vTo.x) / 2,
        y: (vFrom.y + vTo.y) / 2,
      };

      // Selection halo
      if (selectedEdgeId === edge.id) {
        this.layers.underlay.appendChild(
          svgEl('line', {
            x1: vFrom.x,
            y1: vFrom.y,
            x2: vTo.x,
            y2: vTo.y,
            class: 'road-selected-halo',
          })
        );
      }

      // Base visible road line
      const cfg = CONGESTION_CONFIG[edge.congestion] || CONGESTION_CONFIG.low;
      const lineAttrs = {
        x1: seg.x1,
        y1: seg.y1,
        x2: seg.x2,
        y2: seg.y2,
        class: edge.closed ? 'road-line road-closed' : 'road-line',
      };

      if (!edge.closed) {
        lineAttrs.stroke = cfg.color;
        lineAttrs['stroke-width'] = cfg.strokeWidth;
      }

      if (edge.directed) {
        lineAttrs['marker-end'] = 'url(#arrow-oneway)';
      }

      this.layers.edges.appendChild(svgEl('line', lineAttrs));

      // Invisible generous click target
      this.layers.edges.appendChild(
        svgEl('line', {
          x1: vFrom.x,
          y1: vFrom.y,
          x2: vTo.x,
          y2: vTo.y,
          class: 'road-hit',
          'data-edge-id': edge.id,
        })
      );

      // Register high-congestion animated flow markers
      if (!edge.closed && edge.congestion === 'high') {
        for (let k = 0; k < 2; k++) {
          const marker = svgEl('circle', {
            r: 3.1,
            cx: seg.x1,
            cy: seg.y1,
            class: 'high-congestion-marker',
          });
          this.layers.flowMarkers.appendChild(marker);
          this.highFlowItems.push({
            el: marker,
            x1: seg.x1,
            y1: seg.y1,
            x2: seg.x2,
            y2: seg.y2,
            phase: k * 0.5,
          });
        }
      }

      // Register ambient traffic particles for open roads
      if (!edge.closed) {
        const dotColor = edge.ecoCorridor ? '#5D7E63' : '#738277';
        const dot = svgEl('circle', {
          r: 2.3,
          cx: seg.x1,
          cy: seg.y1,
          fill: dotColor,
          opacity: '0.72',
          class: 'commuter-dot',
        });
        this.layers.flowMarkers.appendChild(dot);
        this.commuterItems.push({
          el: dot,
          x1: seg.x1,
          y1: seg.y1,
          x2: seg.x2,
          y2: seg.y2,
          directed: edge.directed,
          congestion: edge.congestion,
          phase: Math.random(),
        });
      }

      // Closed Road Incident Badge (Light Pink `✕` + incident label at midpoint)
      if (edge.closed) {
        const label = `✕ ${edge.incidentType || 'Roadblock'}`;
        const pillWidth = Math.max(76, label.length * 6.4 + 14);
        const badgeG = svgEl('g', {
          class: 'incident-badge',
          'data-edge-id': edge.id,
          transform: `translate(${fullMid.x}, ${fullMid.y})`,
          filter: 'url(#softShadow)',
        });
        badgeG.appendChild(
          svgEl('rect', {
            x: -pillWidth / 2,
            y: -11,
            width: pillWidth,
            height: 22,
            rx: 11,
          })
        );
        badgeG.appendChild(svgEl('text', { x: 0, y: 0.5 }, label));
        this.layers.incidentBadges.appendChild(badgeG);
      } else if (showWeights) {
        // Weight pill offset slightly perpendicular so it stays legible
        const nx = -seg.uy;
        const ny = seg.ux;
        const offset = primaryEdgeSet.has(edge.id) || altEdgeSet.has(edge.id) ? 14 : 11;
        const lx = fullMid.x + nx * offset;
        const ly = fullMid.y + ny * offset;
        const m = graph.getEdgeMetrics(edge);
        const text =
          mode === 'shortest'
            ? `${edge.distanceKm.toFixed(1)} km`
            : mode === 'eco'
            ? `${Math.round(m.emissionsGrams)}g`
            : `${m.travelTimeMin.toFixed(1)}m`;
        const w = Math.max(38, text.length * 6.2 + 10);

        const labelG = svgEl('g', {
          class: 'edge-weight-pill',
          transform: `translate(${lx.toFixed(1)}, ${ly.toFixed(1)})`,
          'pointer-events': 'none',
        });
        labelG.appendChild(
          svgEl('rect', {
            x: -w / 2,
            y: -8.5,
            width: w,
            height: 17,
            rx: 8.5,
          })
        );
        labelG.appendChild(svgEl('text', { x: 0, y: 0.5 }, text));
        this.layers.edgeLabels.appendChild(labelG);
      }
    }

    // 2. Alternative Route Overlay (Dusty Rose dashed)
    if (showAltRoute && altRoute?.found && altRoute.nodeIds.length >= 2) {
      this._renderRoutePolyline(graph, altRoute.nodeIds, 'alt');
    }

    // 3. Optimal Route Overlay (Muted Sage Green + animated tracer)
    if (activeVehicle?.active && activeVehicle.remainingNodeIds?.length >= 1) {
      this._renderActiveVehicleRoute(graph, activeVehicle);
    } else if (primaryRoute?.found && primaryRoute.nodeIds.length >= 2) {
      this._renderRoutePolyline(graph, primaryRoute.nodeIds, 'optimal');
    }

    // 4. Algorithm Stepper Overlay (highlight relaxed edge if active)
    if (algoStepSnapshot?.edgeId) {
      const relEdge = graph.edges.get(algoStepSnapshot.edgeId);
      if (relEdge) {
        const a = graph.vertices.get(relEdge.from);
        const b = graph.vertices.get(relEdge.to);
        if (a && b) {
          this.layers.algoOverlay.appendChild(
            svgEl('line', {
              x1: a.x,
              y1: a.y,
              x2: b.x,
              y2: b.y,
              stroke: '#C4838B',
              'stroke-width': 8,
              'stroke-opacity': 0.35,
              'stroke-linecap': 'round',
            })
          );
        }
      }
    }

    // 5. Render Vertices (intersections / landmarks)
    const visitedSet = new Set(algoStepSnapshot?.visited || []);
    const frontierSet = new Set(algoStepSnapshot?.frontier || []);

    for (const v of graph.vertices.values()) {
      const classes = ['vertex-group'];
      if (v.isGreenHub) classes.push('is-green-hub');
      if (selectedVertexId === v.id || pendingEdgeSourceId === v.id) classes.push('is-selected');
      if (originId === v.id) classes.push('is-origin');
      if (destinationId === v.id) classes.push('is-destination');
      if (visitedSet.has(v.id)) classes.push('is-visited');
      if (frontierSet.has(v.id)) classes.push('is-frontier');

      const g = svgEl('g', {
        class: classes.join(' '),
        'data-vertex-id': v.id,
        transform: `translate(${v.x}, ${v.y})`,
      });

      g.appendChild(
        svgEl('circle', {
          class: 'vertex-ring',
          r: VERTEX_RADIUS + 6,
        })
      );

      g.appendChild(
        svgEl('circle', {
          class: 'vertex-circle',
          r: VERTEX_RADIUS,
          filter: 'url(#softShadow)',
        })
      );

      if (originId === v.id && destinationId === v.id) {
        g.appendChild(svgEl('text', { class: 'vertex-role-badge', y: 0.5 }, 'A/B'));
      } else if (originId === v.id) {
        g.appendChild(svgEl('text', { class: 'vertex-role-badge', y: 0.5 }, 'A'));
      } else if (destinationId === v.id) {
        g.appendChild(svgEl('text', { class: 'vertex-role-badge', y: 0.5 }, 'B'));
      } else if (v.isGreenHub) {
        g.appendChild(
          svgEl('circle', {
            r: 4.2,
            fill: '#7E9D83',
          })
        );
      } else {
        g.appendChild(
          svgEl('circle', {
            r: 3.5,
            fill: '#97A49B',
          })
        );
      }

      // Clean editorial pill label below vertex
      const labelWidth = Math.max(70, v.name.length * 6.5 + 14);
      g.appendChild(
        svgEl('rect', {
          class: 'vertex-label-bg',
          x: -labelWidth / 2,
          y: VERTEX_RADIUS + 6,
          width: labelWidth,
          height: 19,
          rx: 6,
          filter: 'url(#softShadow)',
        })
      );
      g.appendChild(
        svgEl(
          'text',
          {
            class: 'vertex-label-text',
            x: 0,
            y: VERTEX_RADIUS + 15.5,
          },
          v.name
        )
      );

      this.layers.vertices.appendChild(g);
    }

    // 6. Active Dispatched Vehicle / Ambulance
    this.renderActiveVehicle(activeVehicle, mode === 'emergency');
  }

  renderActiveVehicle(vehicle, isAmbulance) {
    this.layers.activeVehicle.innerHTML = '';
    if (!vehicle || !vehicle.active) return;

    const g = svgEl('g', {
      transform: `translate(${vehicle.x.toFixed(1)}, ${vehicle.y.toFixed(1)})`,
      'pointer-events': 'none',
    });
    g.appendChild(
      svgEl('circle', {
        r: 14,
        class: `active-vehicle-halo ${isAmbulance ? 'is-ambulance' : ''}`,
      })
    );
    g.appendChild(
      svgEl('circle', {
        r: 9,
        class: `active-vehicle-body ${isAmbulance ? 'is-ambulance' : ''}`,
        filter: 'url(#softShadow)',
      })
    );
    g.appendChild(
      svgEl(
        'text',
        { class: 'active-vehicle-icon', y: 0.5 },
        isAmbulance ? '✚' : '▸'
      )
    );
    this.layers.activeVehicle.appendChild(g);
  }

  _renderActiveVehicleRoute(graph, vehicle) {
    const startPt = { x: vehicle.x, y: vehicle.y };
    const firstNode = graph.vertices.get(vehicle.remainingNodeIds[0]);
    if (firstNode) {
      const seg0 = trimmedSegment(startPt, firstNode, 0, VERTEX_RADIUS + 5);
      this.layers.routeOverlays.appendChild(
        svgEl('line', {
          x1: startPt.x,
          y1: startPt.y,
          x2: firstNode.x,
          y2: firstNode.y,
          class: 'route-optimal-glow',
        })
      );
      this.layers.routeOverlays.appendChild(
        svgEl('line', {
          x1: seg0.x1,
          y1: seg0.y1,
          x2: seg0.x2,
          y2: seg0.y2,
          class: 'route-optimal-line',
          'marker-end': 'url(#arrow-optimal)',
        })
      );
      this.layers.routeOverlays.appendChild(
        svgEl('line', {
          x1: seg0.x1,
          y1: seg0.y1,
          x2: seg0.x2,
          y2: seg0.y2,
          class: 'route-optimal-tracer',
        })
      );
    }
    if (vehicle.remainingNodeIds.length >= 2) {
      this._renderRoutePolyline(graph, vehicle.remainingNodeIds, 'optimal');
    }
  }

  _renderRoutePolyline(graph, nodeIds, variant) {
    for (let i = 0; i < nodeIds.length - 1; i++) {
      const a = graph.vertices.get(nodeIds[i]);
      const b = graph.vertices.get(nodeIds[i + 1]);
      if (!a || !b) continue;

      const seg = trimmedSegment(a, b, VERTEX_RADIUS, VERTEX_RADIUS + 5);

      if (variant === 'optimal') {
        this.layers.routeOverlays.appendChild(
          svgEl('line', {
            x1: a.x,
            y1: a.y,
            x2: b.x,
            y2: b.y,
            class: 'route-optimal-glow',
          })
        );
        this.layers.routeOverlays.appendChild(
          svgEl('line', {
            x1: seg.x1,
            y1: seg.y1,
            x2: seg.x2,
            y2: seg.y2,
            class: 'route-optimal-line',
            'marker-end': 'url(#arrow-optimal)',
          })
        );
        this.layers.routeOverlays.appendChild(
          svgEl('line', {
            x1: seg.x1,
            y1: seg.y1,
            x2: seg.x2,
            y2: seg.y2,
            class: 'route-optimal-tracer',
          })
        );
      } else {
        // Offset alternative route slightly perpendicular so parallel shared segments stay readable
        const nx = -seg.uy * 4.5;
        const ny = seg.ux * 4.5;
        this.layers.routeOverlays.appendChild(
          svgEl('line', {
            x1: seg.x1 + nx,
            y1: seg.y1 + ny,
            x2: seg.x2 + nx,
            y2: seg.y2 + ny,
            class: 'route-alt-line',
            'marker-end': 'url(#arrow-alt)',
          })
        );
      }
    }
  }

  /**
   * Advance animated high-congestion flow markers & live commuter dots.
   */
  tickAnimation(dtSec, liveTrafficEnabled) {
    // High congestion slow-moving flow markers always gently pulse/glide so the congestion cue is clear
    const highSpeed = 0.14; // intentionally slow to signify congestion
    for (const item of this.highFlowItems) {
      item.phase = (item.phase + dtSec * highSpeed) % 1;
      const t = item.phase;
      item.el.setAttribute('cx', (item.x1 + (item.x2 - item.x1) * t).toFixed(1));
      item.el.setAttribute('cy', (item.y1 + (item.y2 - item.y1) * t).toFixed(1));
    }

    // Commuter traffic particles when Live Flow is active
    for (const item of this.commuterItems) {
      item.el.setAttribute('opacity', liveTrafficEnabled ? '0.78' : '0');
      if (!liveTrafficEnabled) continue;

      const speed =
        item.congestion === 'low' ? 0.36 : item.congestion === 'medium' ? 0.22 : 0.11;
      item.phase = (item.phase + dtSec * speed) % 1;
      const t = item.directed
        ? item.phase
        : item.phase < 0.5
        ? item.phase * 2
        : 2 - item.phase * 2;
      item.el.setAttribute('cx', (item.x1 + (item.x2 - item.x1) * t).toFixed(1));
      item.el.setAttribute('cy', (item.y1 + (item.y2 - item.y1) * t).toFixed(1));
    }
  }
}
