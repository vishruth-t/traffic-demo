/**
 * UrbanFlow Graph Data Structure
 * Models an urban road network with weighted directed (one-way) and undirected (two-way) edges.
 */

export const CONGESTION_CONFIG = {
  low: {
    label: 'Low',
    timeMultiplier: 1.0,
    emissionFactor: 110, // g CO2 per km (smooth eco flow)
    color: '#83A488',
    strokeWidth: 4,
  },
  medium: {
    label: 'Medium',
    timeMultiplier: 1.75,
    emissionFactor: 165, // g CO2 per km (moderate stop-and-go)
    color: '#D6B180',
    strokeWidth: 5,
  },
  high: {
    label: 'High',
    timeMultiplier: 2.85,
    emissionFactor: 255, // g CO2 per km (heavy idling & braking)
    color: '#D1828A',
    strokeWidth: 6,
  },
};

export const INCIDENT_TYPES = ['Accident', 'Construction', 'Roadblock'];

export class UrbanGraph {
  constructor() {
    /** @type {Map<string, {id: string, name: string, x: number, y: number, category: string, isGreenHub?: boolean}>} */
    this.vertices = new Map();
    /** @type {Map<string, {id: string, from: string, to: string, directed: boolean, name: string, distanceKm: number, speedLimitKmh: number, congestion: 'low'|'medium'|'high', closed: boolean, incidentType: string|null, ecoCorridor?: boolean}>} */
    this.edges = new Map();
    /** @type {Map<string, Array<{edgeId: string, targetId: string}>>} */
    this.adjacency = new Map();
  }

  /**
   * Add a vertex (intersection / landmark) to the graph.
   */
  addVertex(vertex) {
    if (!vertex || !vertex.id) {
      throw new Error('Vertex must include an id');
    }
    const clean = {
      id: String(vertex.id),
      name: String(vertex.name || vertex.id),
      x: Number(vertex.x) || 0,
      y: Number(vertex.y) || 0,
      category: String(vertex.category || 'Intersection'),
      isGreenHub: Boolean(vertex.isGreenHub),
    };
    this.vertices.set(clean.id, clean);
    if (!this.adjacency.has(clean.id)) {
      this.adjacency.set(clean.id, []);
    }
    return clean;
  }

  /**
   * Update an existing vertex's metadata or coordinates.
   */
  updateVertex(id, patch) {
    const existing = this.vertices.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch, id };
    this.vertices.set(id, updated);
    return updated;
  }

  /**
   * Remove a vertex and all incident edges.
   */
  removeVertex(id) {
    if (!this.vertices.has(id)) return false;
    const toRemove = [];
    for (const [edgeId, edge] of this.edges.entries()) {
      if (edge.from === id || edge.to === id) {
        toRemove.push(edgeId);
      }
    }
    for (const edgeId of toRemove) {
      this.edges.delete(edgeId);
    }
    this.vertices.delete(id);
    this.rebuildAdjacency();
    return true;
  }

  /**
   * Add a directed or undirected weighted road edge.
   */
  addEdge(edge) {
    if (!edge || !edge.id) {
      throw new Error('Edge must include an id');
    }
    if (!this.vertices.has(edge.from) || !this.vertices.has(edge.to)) {
      throw new Error(`Cannot add edge ${edge.id}: missing endpoint vertex`);
    }
    if (edge.from === edge.to) {
      throw new Error('Self-loops are not allowed in the road network');
    }
    const congestion = CONGESTION_CONFIG[edge.congestion] ? edge.congestion : 'low';
    const closed = Boolean(edge.closed);
    const clean = {
      id: String(edge.id),
      from: String(edge.from),
      to: String(edge.to),
      directed: Boolean(edge.directed),
      name: String(edge.name || 'City Road'),
      distanceKm: Math.max(0.2, Number(edge.distanceKm) || 1.5),
      speedLimitKmh: Math.max(15, Number(edge.speedLimitKmh) || 40),
      congestion,
      closed,
      incidentType: closed ? (edge.incidentType || 'Roadblock') : null,
      ecoCorridor: Boolean(edge.ecoCorridor),
    };
    this.edges.set(clean.id, clean);
    this.rebuildAdjacency();
    return clean;
  }

  /**
   * Update edge attributes and rebuild adjacency if endpoints or directionality changed.
   */
  updateEdge(id, patch) {
    const existing = this.edges.get(id);
    if (!existing) return null;
    const nextClosed = patch.closed !== undefined ? Boolean(patch.closed) : existing.closed;
    const updated = {
      ...existing,
      ...patch,
      id,
      distanceKm: patch.distanceKm !== undefined ? Math.max(0.2, Number(patch.distanceKm)) : existing.distanceKm,
      speedLimitKmh: patch.speedLimitKmh !== undefined ? Math.max(15, Number(patch.speedLimitKmh)) : existing.speedLimitKmh,
      congestion: patch.congestion && CONGESTION_CONFIG[patch.congestion] ? patch.congestion : existing.congestion,
      closed: nextClosed,
      incidentType: nextClosed
        ? (patch.incidentType || existing.incidentType || 'Roadblock')
        : null,
    };
    this.edges.set(id, updated);
    this.rebuildAdjacency();
    return updated;
  }

  /**
   * Reverse a directed edge's direction.
   */
  reverseEdge(id) {
    const existing = this.edges.get(id);
    if (!existing) return null;
    const updated = {
      ...existing,
      from: existing.to,
      to: existing.from,
    };
    this.edges.set(id, updated);
    this.rebuildAdjacency();
    return updated;
  }

  /**
   * Remove an edge by id.
   */
  removeEdge(id) {
    const deleted = this.edges.delete(id);
    if (deleted) {
      this.rebuildAdjacency();
    }
    return deleted;
  }

  /**
   * Reconstruct the adjacency list from vertices and edges.
   */
  rebuildAdjacency() {
    this.adjacency.clear();
    for (const id of this.vertices.keys()) {
      this.adjacency.set(id, []);
    }
    for (const edge of this.edges.values()) {
      if (this.adjacency.has(edge.from) && this.vertices.has(edge.to)) {
        this.adjacency.get(edge.from).push({ edgeId: edge.id, targetId: edge.to });
      }
      if (!edge.directed && this.adjacency.has(edge.to) && this.vertices.has(edge.from)) {
        this.adjacency.get(edge.to).push({ edgeId: edge.id, targetId: edge.from });
      }
    }
  }

  /**
   * Get outgoing traversable edges from vertexId.
   * Respects edge closures and directedness.
   */
  getOutgoing(vertexId, { includeClosed = false } = {}) {
    const entries = this.adjacency.get(vertexId) || [];
    const results = [];
    for (const entry of entries) {
      const edge = this.edges.get(entry.edgeId);
      if (!edge) continue;
      if (!includeClosed && edge.closed) continue;
      results.push({ edge, targetId: entry.targetId });
    }
    return results;
  }

  /**
   * Compute dynamic metrics for a single edge.
   */
  getEdgeMetrics(edge) {
    const cfg = CONGESTION_CONFIG[edge.congestion] || CONGESTION_CONFIG.low;
    const freeFlowMinutes = (edge.distanceKm / edge.speedLimitKmh) * 60;
    const travelTimeMin = freeFlowMinutes * cfg.timeMultiplier;
    const ecoDiscount = edge.ecoCorridor ? 0.82 : 1.0;
    const emissionsGrams = edge.distanceKm * cfg.emissionFactor * ecoDiscount;
    return {
      freeFlowMinutes,
      travelTimeMin,
      emissionsGrams,
      congestionMultiplier: cfg.timeMultiplier,
    };
  }

  /**
   * Compute the scalar edge weight for a routing mode:
   * - 'fastest': congestion-weighted travel time (minutes)
   * - 'shortest': physical road distance (km)
   * - 'eco': SDG 11 CO2 emissions score (grams CO2, rewarding green corridors & smooth flow)
   * - 'emergency': emergency vehicle priority (reduces congestion penalty by 60% on open roads)
   */
  getEdgeWeight(edge, mode = 'fastest') {
    if (edge.closed) return Infinity;
    const metrics = this.getEdgeMetrics(edge);
    switch (mode) {
      case 'shortest':
        return edge.distanceKm;
      case 'eco':
        return metrics.emissionsGrams;
      case 'emergency': {
        const reducedMultiplier = 1 + (metrics.congestionMultiplier - 1) * 0.35;
        return metrics.freeFlowMinutes * reducedMultiplier;
      }
      case 'fastest':
      default:
        return metrics.travelTimeMin;
    }
  }

  /**
   * Return summary statistics for the graph.
   */
  getSummary() {
    let directedCount = 0;
    let undirectedCount = 0;
    let closedCount = 0;
    const congestionCounts = { low: 0, medium: 0, high: 0 };

    for (const edge of this.edges.values()) {
      if (edge.directed) directedCount++;
      else undirectedCount++;
      if (edge.closed) closedCount++;
      else congestionCounts[edge.congestion]++;
    }

    return {
      vertexCount: this.vertices.size,
      edgeCount: this.edges.size,
      directedCount,
      undirectedCount,
      closedCount,
      congestionCounts,
    };
  }

  /**
   * Deep clone graph state.
   */
  clone() {
    const copy = new UrbanGraph();
    for (const v of this.vertices.values()) {
      copy.addVertex({ ...v });
    }
    for (const e of this.edges.values()) {
      copy.addEdge({ ...e });
    }
    return copy;
  }
}
