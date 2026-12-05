import test from 'node:test';
import assert from 'node:assert/strict';

import { UrbanGraph } from '../src/graph.js';
import {
  CANONICAL_NODE_IDS,
  CITY_MAPS,
  createPresetGraph,
} from '../src/presetData.js';
import {
  findShortestPath,
  findAlternativeRoute,
  computeNetworkMetrics,
  computeMidRouteFromPosition,
} from '../src/algorithms.js';

test('All three cities preserve canonical node IDs n1..n15 and expected city sizes', () => {
  for (const cityId of ['bengaluru', 'mumbai', 'mysore']) {
    const graph = createPresetGraph(cityId, 'balanced');
    const summary = graph.getSummary();

    if (cityId === 'bengaluru') {
      assert.equal(summary.vertexCount, 16, 'bengaluru should have 16 vertices including Bangalore Hospital');
      assert.equal(summary.edgeCount, 26, 'bengaluru should have 26 edges');
      const bh = graph.vertices.get('n16');
      assert.ok(bh && bh.name === 'Bangalore Hospital');
      const bsk = graph.vertices.get('n15');
      assert.ok(Math.hypot(bh.x - bsk.x, bh.y - bsk.y) < 180, 'Bangalore Hospital should be near Banashankari');
    } else {
      assert.equal(summary.vertexCount, 15, `${cityId} should have 15 vertices`);
      assert.ok(
        summary.edgeCount >= 22 && summary.edgeCount <= 25,
        `${cityId} edge count (${summary.edgeCount}) should be 22-25`
      );
      assert.deepEqual(Array.from(graph.vertices.keys()), CANONICAL_NODE_IDS);
    }

    assert.ok(summary.directedCount >= 1, `${cityId} should include one-way street(s)`);
    for (const id of CANONICAL_NODE_IDS) {
      assert.ok(graph.vertices.has(id), `${cityId} missing canonical node ${id}`);
    }
  }
});

test('Bengaluru hospital scenario routes from MG Road to Bangalore Hospital', () => {
  const sc = CITY_MAPS.bengaluru.scenarios.hospitalDispatch;
  assert.ok(sc, 'hospitalDispatch scenario should exist');
  assert.equal(sc.origin, 'n2');
  assert.equal(sc.destination, 'n16');
  assert.equal(sc.mode, 'emergency');

  const graph = createPresetGraph('bengaluru', 'hospitalDispatch');
  assert.equal(graph.vertices.get(sc.origin).name, 'MG Road');
  assert.equal(graph.vertices.get(sc.destination).name, 'Bangalore Hospital');

  const route = findShortestPath(graph, sc.origin, sc.destination, {
    algorithm: 'dijkstra',
    mode: sc.mode,
  });
  assert.equal(route.found, true);
  assert.equal(route.nodeIds[0], 'n2');
  assert.equal(route.nodeIds[route.nodeIds.length - 1], 'n16');
});

test('All three city networks are 100% strongly reachable in balanced mode', () => {
  for (const cityId of ['bengaluru', 'mumbai', 'mysore']) {
    const graph = createPresetGraph(cityId, 'balanced');
    const metrics = computeNetworkMetrics(graph);
    assert.equal(metrics.reachabilityPct, 100, `${cityId} should be 100% reachable`);
    assert.ok(metrics.bottlenecks.length > 0);
  }
});

test('City-specific scenarios build cleanly and have valid origins and destinations', () => {
  for (const [cityId, city] of Object.entries(CITY_MAPS)) {
    for (const [scenarioId, scenario] of Object.entries(city.scenarios)) {
      const graph = createPresetGraph(cityId, scenarioId);
      assert.ok(graph.vertices.has(scenario.origin), `${cityId}/${scenarioId} missing origin`);
      assert.ok(graph.vertices.has(scenario.destination), `${cityId}/${scenarioId} missing destination`);
      const route = findShortestPath(graph, scenario.origin, scenario.destination, {
        algorithm: 'dijkstra',
        mode: scenario.mode,
      });
      assert.equal(route.found, true, `${cityId}/${scenarioId} route should be reachable`);
    }
  }
});

test('Spot-check real-world road distances across Bengaluru, Mumbai, and Mysore', () => {
  const blr = createPresetGraph('bengaluru', 'balanced');
  assert.equal(blr.edges.get('e20').distanceKm, 28.0); // Hebbal <-> Kempegowda Intl. Airport
  assert.equal(blr.edges.get('e13').distanceKm, 9.8);  // Silk Board <-> Electronic City

  const mum = createPresetGraph('mumbai', 'balanced');
  assert.equal(mum.edges.get('e7').distanceKm, 7.5);   // Worli Sea Face -> Bandra West (Sea Link)
  assert.equal(mum.edges.get('e17').distanceKm, 17.5); // Chembur <-> Thane West

  const mys = createPresetGraph('mysore', 'balanced');
  assert.equal(mys.edges.get('e1').distanceKm, 1.8);   // Mysore Palace <-> Sayyaji Rao Rd
  assert.equal(mys.edges.get('e15').distanceKm, 2.8);  // Hebbal Industrial <-> Infosys Campus
});

test('Exact-position mid-route recalculation reroutes cleanly when current or upcoming road closes', () => {
  const graph = createPresetGraph('bengaluru', 'balanced');
  // Vehicle is mid-edge on e1 (n1 Majestic <-> n2 MG Road) at 40% progress heading to n7 Whitefield
  const vehiclePos = {
    x: 425,
    y: 298,
    fromId: 'n1',
    toId: 'n2',
    edgeId: 'e1',
    progress: 0.4,
  };

  // Close e9 (Indiranagar <-> Marathahalli) mid-trip -> should still continue through n2 and reroute via KR Puram
  graph.updateEdge('e9', { closed: true, incidentType: 'Accident' });
  const rerouted = computeMidRouteFromPosition(graph, vehiclePos, 'n7', {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });
  assert.equal(rerouted.found, true);
  assert.equal(rerouted.turnedAround, false);
  assert.equal(rerouted.nextNodeId, 'n2');
  assert.ok(!rerouted.edgeIds.includes('e9'));

  // Close current two-way segment e1 right in front of vehicle -> turns around from exact position back to n1
  graph.updateEdge('e1', { closed: true, incidentType: 'Roadblock' });
  const turned = computeMidRouteFromPosition(graph, vehiclePos, 'n7', {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });
  assert.equal(turned.found, true);
  assert.equal(turned.turnedAround, true);
  assert.equal(turned.nextNodeId, 'n1');
});

test('Directed one-way streets cannot be traversed in reverse', () => {
  const g = new UrbanGraph();
  g.addVertex({ id: 'a', name: 'A', x: 0, y: 0 });
  g.addVertex({ id: 'b', name: 'B', x: 100, y: 0 });
  g.addEdge({
    id: 'oneway',
    from: 'a',
    to: 'b',
    directed: true,
    name: 'One Way St',
    distanceKm: 1.0,
    speedLimitKmh: 40,
    congestion: 'low',
  });

  const forward = findShortestPath(g, 'a', 'b', { algorithm: 'dijkstra', mode: 'shortest' });
  const reverse = findShortestPath(g, 'b', 'a', { algorithm: 'dijkstra', mode: 'shortest' });

  assert.equal(forward.found, true);
  assert.deepEqual(forward.nodeIds, ['a', 'b']);
  assert.equal(reverse.found, false);
});

test('Dijkstra and A* agree on optimal cost across all four modes including Ambulance', () => {
  const graph = createPresetGraph('mumbai', 'balanced');
  for (const mode of ['fastest', 'shortest', 'eco', 'emergency']) {
    const dRes = findShortestPath(graph, 'n1', 'n12', {
      algorithm: 'dijkstra',
      mode,
    });
    const aRes = findShortestPath(graph, 'n1', 'n12', {
      algorithm: 'astar',
      mode,
    });

    assert.equal(dRes.found, true);
    assert.equal(aRes.found, true);
    assert.ok(
      Math.abs(dRes.totalWeight - aRes.totalWeight) < 1e-6,
      `Cost mismatch in mode ${mode}: Dijkstra=${dRes.totalWeight}, A*=${aRes.totalWeight}`
    );
  }
});

test('Alternative route discovery finds a distinct backup path', () => {
  const graph = createPresetGraph('mysore', 'balanced');
  const primary = findShortestPath(graph, 'n1', 'n15', {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });
  const alt = findAlternativeRoute(graph, 'n1', 'n15', primary, {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });

  assert.ok(alt && alt.found);
  assert.notEqual(primary.nodeIds.join('->'), alt.nodeIds.join('->'));
});
