/**
 * Graph Pathfinding & SDG 11 Urban Network Analytics
 * Implements Dijkstra, A*, Alternative Route Discovery, and Resilience/Bottleneck analysis.
 */

function heuristicEstimate(graph, nodeId, goalId, mode) {
  const a = graph.vertices.get(nodeId);
  const b = graph.vertices.get(goalId);
  if (!a || !b) return 0;

  // Approximate pixel-to-km scale matching our 1040x660 city grid (~120 px ≈ 1 km)
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const distKm = Math.hypot(dx, dy) / 135;

  switch (mode) {
    case 'shortest':
      return distKm * 0.8;
    case 'eco':
      return distKm * 80; // lower-bound CO2 g/km
    case 'emergency':
    case 'fastest':
    default:
      return (distKm / 60) * 60 * 0.8; // optimistic 60 km/h
  }
}

function popMin(queue, scores) {
  let bestIdx = 0;
  let bestScore = scores.get(queue[0]) ?? Infinity;
  for (let i = 1; i < queue.length; i++) {
    const s = scores.get(queue[i]) ?? Infinity;
    if (s < bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  }
  const [item] = queue.splice(bestIdx, 1);
  return item;
}

/**
 * Find optimal path using Dijkstra's or A* algorithm.
 */
export function findShortestPath(
  graph,
  startId,
  endId,
  { algorithm = 'dijkstra', mode = 'fastest', excludedEdgeIds = null } = {}
) {
  if (!graph.vertices.has(startId) || !graph.vertices.has(endId)) {
    return {
      found: false,
      algorithm,
      mode,
      nodeIds: [],
      edgeIds: [],
      totalWeight: Infinity,
      totalDistanceKm: 0,
      totalTimeMin: 0,
      totalEmissionsGrams: 0,
      baselineEmissionsGrams: 0,
      co2SavedGrams: 0,
      visitedOrder: [],
      steps: [],
    };
  }

  const dist = new Map();
  const fScore = new Map();
  const prevNode = new Map();
  const prevEdge = new Map();
  const visited = new Set();
  const visitedOrder = [];
  const steps = [];

  for (const id of graph.vertices.keys()) {
    dist.set(id, Infinity);
    fScore.set(id, Infinity);
  }

  dist.set(startId, 0);
  const hStart = algorithm === 'astar' ? heuristicEstimate(graph, startId, endId, mode) : 0;
  fScore.set(startId, hStart);

  const openQueue = [startId];

  while (openQueue.length > 0) {
    const current = popMin(openQueue, algorithm === 'astar' ? fScore : dist);
    if (visited.has(current)) continue;

    visited.add(current);
    visitedOrder.push(current);

    steps.push({
      type: 'visit',
      nodeId: current,
      distance: dist.get(current),
      visited: Array.from(visited),
      frontier: openQueue.filter((id) => !visited.has(id)),
      relaxedEdgeId: prevEdge.get(current) || null,
    });

    if (current === endId) {
      break;
    }

    const outgoing = graph.getOutgoing(current, { includeClosed: false });
    for (const { edge, targetId } of outgoing) {
      if (excludedEdgeIds && excludedEdgeIds.has(edge.id)) continue;
      if (visited.has(targetId)) continue;

      const weight = graph.getEdgeWeight(edge, mode);
      if (!Number.isFinite(weight)) continue;

      const candidate = dist.get(current) + weight;
      if (candidate < dist.get(targetId)) {
        dist.set(targetId, candidate);
        const h = algorithm === 'astar' ? heuristicEstimate(graph, targetId, endId, mode) : 0;
        fScore.set(targetId, candidate + h);
        prevNode.set(targetId, current);
        prevEdge.set(targetId, edge.id);

        if (!openQueue.includes(targetId)) {
          openQueue.push(targetId);
        }

        steps.push({
          type: 'relax',
          nodeId: targetId,
          fromId: current,
          edgeId: edge.id,
          newDistance: candidate,
          visited: Array.from(visited),
          frontier: openQueue.filter((id) => !visited.has(id)),
        });
      }
    }
  }

  if (!Number.isFinite(dist.get(endId))) {
    return {
      found: false,
      algorithm,
      mode,
      nodeIds: [],
      edgeIds: [],
      totalWeight: Infinity,
      totalDistanceKm: 0,
      totalTimeMin: 0,
      totalEmissionsGrams: 0,
      baselineEmissionsGrams: 0,
      co2SavedGrams: 0,
      visitedOrder,
      steps,
    };
  }

  // Reconstruct node and edge lists
  const nodeIds = [];
  const edgeIds = [];
  let cursor = endId;
  while (cursor) {
    nodeIds.unshift(cursor);
    const eId = prevEdge.get(cursor);
    if (eId) edgeIds.unshift(eId);
    cursor = prevNode.get(cursor);
  }

  let totalDistanceKm = 0;
  let totalTimeMin = 0;
  let totalEmissionsGrams = 0;
  for (const eId of edgeIds) {
    const edge = graph.edges.get(eId);
    if (!edge) continue;
    const m = graph.getEdgeMetrics(edge);
    totalDistanceKm += edge.distanceKm;
    totalTimeMin += m.travelTimeMin;
    totalEmissionsGrams += m.emissionsGrams;
  }

  // Baseline comparison: typical urban congested stop-and-go commute (~210 g CO2/km)
  const baselineEmissionsGrams = totalDistanceKm * 210;
  const co2SavedGrams = Math.max(0, baselineEmissionsGrams - totalEmissionsGrams);

  return {
    found: true,
    algorithm,
    mode,
    nodeIds,
    edgeIds,
    totalWeight: dist.get(endId),
    totalDistanceKm,
    totalTimeMin,
    totalEmissionsGrams,
    baselineEmissionsGrams,
    co2SavedGrams,
    visitedOrder,
    steps,
  };
}

/**
 * Discover the best distinct alternative route by evaluating paths when each edge
 * of the primary path is temporarily excluded (Yen's k=2 single-spur strategy).
 */
export function findAlternativeRoute(
  graph,
  startId,
  endId,
  primaryResult,
  { algorithm = 'dijkstra', mode = 'fastest' } = {}
) {
  if (!primaryResult || !primaryResult.found || primaryResult.edgeIds.length === 0) {
    return null;
  }

  const primarySignature = primaryResult.nodeIds.join('->');
  let bestAlt = null;

  for (const edgeId of primaryResult.edgeIds) {
    const candidate = findShortestPath(graph, startId, endId, {
      algorithm,
      mode,
      excludedEdgeIds: new Set([edgeId]),
    });

    if (!candidate.found) continue;
    const sig = candidate.nodeIds.join('->');
    if (sig === primarySignature) continue;

    if (!bestAlt || candidate.totalWeight < bestAlt.totalWeight) {
      bestAlt = candidate;
    }
  }

  return bestAlt;
}

/**
 * Compute urban network health, reachability, SDG 11 Sustainability Score, and edge bottlenecks.
 */
export function computeNetworkMetrics(graph) {
  const vertexIds = Array.from(graph.vertices.keys());
  const summary = graph.getSummary();
  const totalVertices = vertexIds.length;

  // All-pairs shortest path load for bottleneck & reachability analysis
  const edgeLoad = new Map();
  for (const edgeId of graph.edges.keys()) {
    edgeLoad.set(edgeId, 0);
  }

  let reachablePairs = 0;
  let totalPairs = 0;
  let avgPathTimeSum = 0;

  for (let i = 0; i < totalVertices; i++) {
    for (let j = 0; j < totalVertices; j++) {
      if (i === j) continue;
      totalPairs++;
      const res = findShortestPath(graph, vertexIds[i], vertexIds[j], {
        algorithm: 'dijkstra',
        mode: 'fastest',
      });
      if (res.found) {
        reachablePairs++;
        avgPathTimeSum += res.totalTimeMin;
        for (const eId of res.edgeIds) {
          edgeLoad.set(eId, (edgeLoad.get(eId) || 0) + 1);
        }
      }
    }
  }

  const reachabilityPct = totalPairs > 0 ? Math.round((reachablePairs / totalPairs) * 100) : 100;
  const openEdges = Math.max(1, summary.edgeCount - summary.closedCount);
  const congestionScore =
    (summary.congestionCounts.low * 100 +
      summary.congestionCounts.medium * 60 +
      summary.congestionCounts.high * 20) /
    openEdges;

  let ecoCorridorCount = 0;
  for (const edge of graph.edges.values()) {
    if (edge.ecoCorridor && !edge.closed) ecoCorridorCount++;
  }
  const ecoShareBonus = (ecoCorridorCount / openEdges) * 18;
  const closurePenalty = summary.edgeCount > 0 ? (summary.closedCount / summary.edgeCount) * 35 : 0;

  const sustainabilityScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(reachabilityPct * 0.42 + congestionScore * 0.45 + ecoShareBonus - closurePenalty)
    )
  );

  const bottlenecks = Array.from(edgeLoad.entries())
    .map(([edgeId, load]) => ({
      edge: graph.edges.get(edgeId),
      load,
    }))
    .filter((item) => item.edge && !item.edge.closed && item.load > 0)
    .sort((a, b) => b.load - a.load)
    .slice(0, 3);

  return {
    reachabilityPct,
    avgNetworkTripMin: reachablePairs > 0 ? avgPathTimeSum / reachablePairs : 0,
    sustainabilityScore,
    ecoCorridorCount,
    bottlenecks,
    summary,
  };
}

/**
 * Recalculate an optimal path from an active vehicle's exact mid-edge position
 * without resetting back to the original trip origin.
 */
export function computeMidRouteFromPosition(
  graph,
  vehiclePos,
  destinationId,
  { algorithm = 'dijkstra', mode = 'fastest' } = {}
) {
  const { fromId, toId, edgeId, progress = 0 } = vehiclePos || {};
  const clampedProgress = Math.max(0, Math.min(1, progress));
  const edge = edgeId ? graph.edges.get(edgeId) : null;

  const candidates = [];

  const evaluateBranch = (nextNodeId, segFraction, turnedAround) => {
    if (!graph.vertices.has(nextNodeId)) return;

    const edgeMetrics = edge ? graph.getEdgeMetrics(edge) : { travelTimeMin: 0 };
    const edgeWeight = edge && !edge.closed ? graph.getEdgeWeight(edge, mode) : 0;
    const partialWeight = edgeWeight * segFraction;
    const partialDist = edge ? edge.distanceKm * segFraction : 0;
    const partialTime = edgeMetrics.travelTimeMin * segFraction;

    if (nextNodeId === destinationId) {
      candidates.push({
        found: true,
        nextNodeId,
        turnedAround,
        remainingProgress: segFraction,
        nodeIds: [nextNodeId],
        edgeIds: edge ? [edge.id] : [],
        totalWeight: partialWeight,
        totalDistanceKm: partialDist,
        totalTimeMin: partialTime,
      });
      return;
    }

    const tail = findShortestPath(graph, nextNodeId, destinationId, { algorithm, mode });
    if (!tail.found) return;

    candidates.push({
      found: true,
      nextNodeId,
      turnedAround,
      remainingProgress: segFraction,
      nodeIds: tail.nodeIds,
      edgeIds: edge ? [edge.id, ...tail.edgeIds] : tail.edgeIds,
      totalWeight: partialWeight + tail.totalWeight,
      totalDistanceKm: partialDist + tail.totalDistanceKm,
      totalTimeMin: partialTime + tail.totalTimeMin,
    });
  };

  if (edge && !edge.closed) {
    const canContinueForward = !edge.directed || edge.from === fromId;
    if (canContinueForward) {
      evaluateBranch(toId, 1 - clampedProgress, false);
    }
    const canTurnAround = !edge.directed || edge.from === toId;
    if (canTurnAround) {
      evaluateBranch(fromId, clampedProgress, true);
    }
  } else {
    // Current segment closed or removed mid-trip: reverse to fromId on two-way roads,
    // or clear forward to toId if one-way.
    const canTurnBack = !edge || !edge.directed;
    if (canTurnBack && graph.vertices.has(fromId)) {
      evaluateBranch(fromId, clampedProgress, true);
    }
    if (candidates.length === 0 && graph.vertices.has(toId)) {
      evaluateBranch(toId, 1 - clampedProgress, false);
    }
  }

  if (candidates.length === 0) {
    return {
      found: false,
      nextNodeId: null,
      turnedAround: false,
      remainingProgress: 0,
      nodeIds: [],
      edgeIds: [],
      totalWeight: Infinity,
      totalDistanceKm: 0,
      totalTimeMin: 0,
    };
  }

  candidates.sort((a, b) => a.totalWeight - b.totalWeight);
  return candidates[0];
}
