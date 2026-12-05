const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildTopologyGraph } = require('../src/lib/topology-graph.ts');

const infra = [
  { id: 'r1', hostname: 'CORE-RTR', managementIp: '10.0.0.1', deviceType: 'ROUTER', manufacturer: 'Cisco', model: 'ISR4331', status: 'ONLINE' },
  { id: 's1', hostname: 'ACC-SW1', managementIp: '10.0.10.2', deviceType: 'SWITCH', manufacturer: 'Cisco', model: 'C9300-24T', status: 'ONLINE' },
];
const links = [
  {
    id: 'l1',
    sourceDeviceId: 'r1',
    sourceInterface: 'Gi0/0/1',
    destinationDeviceId: 's1',
    destinationHostname: 'ACC-SW1',
    destinationInterface: 'Gi1/0/24',
    protocol: 'LLDP',
    confidence: 'CONFIRMED',
  },
];

test('never fabricates connections for unattached endpoints', () => {
  const endpoints = [
    { id: 'e1', hostname: 'WS-01', ipAddress: '10.0.20.10', operatingSystem: 'Windows 11 Pro', osClassification: 'windows11', onlineStatus: 'ONLINE', switchId: null, vlanId: 'v20' },
    { id: 'e2', hostname: 'WS-02', ipAddress: '10.0.20.11', operatingSystem: 'Windows 10 Pro', osClassification: 'windows10', onlineStatus: 'ONLINE', switchId: 's1', vlanId: 'v20' },
  ];
  const g = buildTopologyGraph(infra, links, endpoints);
  assert.equal(g.stats.confirmedEdges, 1);
  assert.equal(g.stats.unattachedCount, 1);
  assert.equal(g.unattachedEndpoints[0].id, 'e1');
  assert.equal(g.edges.some((e) => e.targetId === 'ep:e1'), false);
  assert.equal(g.edges.some((e) => e.targetId === 'ep:e2'), true);
});

test('clusters 500 endpoints per switch safely when collapsed', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({
    id: `ep-${i}`,
    hostname: `PC-${i}`,
    ipAddress: `10.0.20.${(i % 250) + 2}`,
    operatingSystem: 'Windows 11 Pro',
    osClassification: 'windows11',
    onlineStatus: 'ONLINE',
    switchId: 's1',
    vlanId: 'v20',
  }));
  const g = buildTopologyGraph(infra, links, many, { maxEndpointsPerSwitch: 8 });
  assert.equal(g.stats.linkedEndpointCount, 500);
  const cluster = g.nodes.find((n) => n.kind === 'CLUSTER');
  assert.ok(cluster);
  assert.equal(cluster.endpointCount, 492);
});
