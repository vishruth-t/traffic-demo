import test from 'node:test';
import assert from 'node:assert/strict';

import { UrbanGraph } from '../src/graph.js';
import { createPresetGraph } from '../src/presetData.js';
import {
  findShortestPath,
  findAlternativeRoute,
  computeNetworkMetrics,
} from '../src/algorithms.js';

test('Preset city network launches with 12 named vertices and 20 weighted edges (mixed directed & undirected)', () => {
  const graph = createPresetGraph('default');
  const summary = graph.getSummary();

  assert.equal(summary.vertexCount, 12);
  assert.equal(summary.edgeCount, 20);
  assert.ok(summary.directedCount >= 4, 'Should include multiple one-way directed streets');
  assert.ok(summary.undirectedCount >= 10, 'Should include multiple two-way roads');

  const requiredNames = [
    'Majestic',
    'Bangalore Hospital',
    'Manyatha Tech Park',
    'RNSIT',
    'KR Market',
    'Banashankari',
    'Botanical Garden',
    'Solar Harbor',
    'Electronic City',
    'Commercial Street',
    'Kengeri',
    'Jayanagar',
  ];
  const actualNames = new Set(Array.from(graph.vertices.values()).map((v) => v.name));
  for (const name of requiredNames) {
    assert.ok(actualNames.has(name), `Missing required vertex: ${name}`);
  }
});

test('All 12 vertices remain strongly reachable even with initial closed Grand Concourse construction', () => {
  const graph = createPresetGraph('default');
  const metrics = computeNetworkMetrics(graph);
  assert.equal(metrics.reachabilityPct, 100);
  assert.ok(metrics.bottlenecks.length > 0);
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

test('Closed roads are avoided and trigger dynamic rerouting', () => {
  const graph = createPresetGraph('default');
  // Reopen e11 first so KR Market -> Banashankari is direct
  graph.updateEdge('e11', { closed: false });
  const direct = findShortestPath(graph, 'market-square', 'civic-center', {
    algorithm: 'dijkstra',
    mode: 'shortest',
  });
  assert.equal(direct.found, true);
  assert.deepEqual(direct.nodeIds, ['market-square', 'civic-center']);

  // Now close e11 due to an accident
  graph.updateEdge('e11', { closed: true, incidentType: 'Accident' });
  const rerouted = findShortestPath(graph, 'market-square', 'civic-center', {
    algorithm: 'dijkstra',
    mode: 'shortest',
  });
  assert.equal(rerouted.found, true);
  assert.ok(!rerouted.edgeIds.includes('e11'));
  assert.ok(rerouted.nodeIds.length > 2);
});

test('Dijkstra and A* agree on optimal cost across fastest, shortest, and eco modes', () => {
  const graph = createPresetGraph('default');
  for (const mode of ['fastest', 'shortest', 'eco', 'emergency']) {
    const dRes = findShortestPath(graph, 'central-station', 'city-university', {
      algorithm: 'dijkstra',
      mode,
    });
    const aRes = findShortestPath(graph, 'central-station', 'city-university', {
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
  const graph = createPresetGraph('default');
  const primary = findShortestPath(graph, 'central-station', 'city-university', {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });
  const alt = findAlternativeRoute(graph, 'central-station', 'city-university', primary, {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });

  assert.ok(alt && alt.found);
  assert.notEqual(primary.nodeIds.join('->'), alt.nodeIds.join('->'));
  assert.ok(alt.totalWeight >= primary.totalWeight);
});

test('Dynamic vertex and edge CRUD updates adjacency list cleanly', () => {
  const graph = createPresetGraph('default');
  graph.addVertex({ id: 'v13', name: 'Solar Park', x: 500, y: 600 });
  graph.addEdge({
    id: 'e21',
    from: 'eco-district',
    to: 'v13',
    directed: false,
    name: 'Solar Link',
    distanceKm: 1.2,
    congestion: 'low',
  });
  assert.equal(graph.vertices.size, 13);
  assert.equal(graph.edges.size, 21);

  const route = findShortestPath(graph, 'central-station', 'v13', {
    algorithm: 'dijkstra',
    mode: 'fastest',
  });
  assert.equal(route.found, true);

  graph.removeVertex('v13');
  assert.equal(graph.vertices.size, 12);
  assert.equal(graph.edges.size, 20);
});
