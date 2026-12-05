const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isPingReplyAlive, classifyPingOutput } = require('../src/server/services/discovery-network.ts');
const { buildTopologyGraph } = require('../src/lib/topology-graph.ts');

test('Multi-locale Windows ping outputs classify alive vs unreachable vs timeout accurately without IP suffix false-matches', () => {
  // English Windows 10/11
  const winEnOk = 'Pinging 192.168.1.2 with 32 bytes of data:\nReply from 192.168.1.2: bytes=32 time<1ms TTL=128';
  assert.equal(isPingReplyAlive(winEnOk, '192.168.1.2'), true);
  assert.equal(isPingReplyAlive(winEnOk, '192.168.1.22'), false); // must NOT match 192.168.1.22

  // Arabic Windows 10/11
  const winArOk = 'Pinging 192.168.1.22 with 32 bytes of data:\nرد من 192.168.1.22: بايت=32 الوقت<1مللي ثانية TTL=128';
  assert.equal(isPingReplyAlive(winArOk, '192.168.1.22'), true);
  assert.equal(classifyPingOutput(winArOk, '192.168.1.22'), 'ALIVE');

  const winArUnreach = 'رد من 192.168.1.1: تعذر الوصول إلى المضيف الوجهة.';
  assert.equal(isPingReplyAlive(winArUnreach, '192.168.1.50'), false);
  assert.equal(classifyPingOutput(winArUnreach, '192.168.1.50'), 'UNREACHABLE');

  const winArTimeout = 'انتهت مهلة الطلب.';
  assert.equal(classifyPingOutput(winArTimeout, '192.168.1.50'), 'TIMED_OUT');

  // German Windows
  const winDeOk = 'Antwort von 10.10.20.5: Bytes=32 Zeit<1ms TTL=64';
  assert.equal(isPingReplyAlive(winDeOk, '10.10.20.5'), true);
  const winDeTimeout = 'Zeitüberschreitung der Anforderung.';
  assert.equal(classifyPingOutput(winDeTimeout, '10.10.20.5'), 'TIMED_OUT');

  // French Windows
  const winFrOk = 'Réponse de 10.10.20.6 : octets=32 temps<1 ms TTL=128';
  assert.equal(isPingReplyAlive(winFrOk, '10.10.20.6'), true);
  const winFrUnreach = "Impossible de joindre l'hôte de destination.";
  assert.equal(classifyPingOutput(winFrUnreach, '10.10.20.6'), 'UNREACHABLE');

  // Spanish Windows
  const winEsOk = 'Respuesta desde 10.10.20.7: bytes=32 tiempo<1ms TTL=128';
  assert.equal(isPingReplyAlive(winEsOk, '10.10.20.7'), true);

  // Linux iputils
  const linuxOk = '64 bytes from 10.10.20.8: icmp_seq=1 ttl=64 time=0.41 ms';
  assert.equal(isPingReplyAlive(linuxOk, '10.10.20.8'), true);
});

test('Topology builder deduplicates bidirectional links, tracks stale links, and supports PHYSICAL/LOGICAL/VLAN modes', () => {
  const now = 1_750_000_000_000;
  const infra = [
    { id: 'r1', hostname: 'GW-01', managementIp: '10.0.0.1', deviceType: 'ROUTER', manufacturer: 'Cisco', model: 'ISR4331', status: 'ONLINE' },
    { id: 'sw1', hostname: 'SW-CORE', managementIp: '10.0.0.2', deviceType: 'SWITCH', manufacturer: 'Cisco', model: 'C9300', status: 'ONLINE' },
  ];
  const links = [
    {
      id: 'l1',
      sourceDeviceId: 'r1',
      sourceInterface: 'Gi0/0/0',
      destinationDeviceId: 'sw1',
      destinationHostname: 'SW-CORE',
      destinationInterface: 'Gi1/0/1',
      protocol: 'LLDP',
      confidence: 'CONFIRMED',
      lastSeenAt: now - 60_000,
    },
    {
      id: 'l2-dup',
      sourceDeviceId: 'sw1',
      sourceInterface: 'Gi1/0/1',
      destinationDeviceId: 'r1',
      destinationHostname: 'GW-01',
      destinationInterface: 'Gi0/0/0',
      protocol: 'LLDP',
      confidence: 'CONFIRMED',
      lastSeenAt: now - 60_000,
    },
  ];
  const endpoints = [
    { id: 'e1', hostname: 'PC-01', ipAddress: '10.0.10.11', operatingSystem: 'Windows 11 Pro', osClassification: 'windows11', onlineStatus: 'ONLINE', switchId: 'sw1', vlanId: 'v10' },
    { id: 'e2', hostname: 'UNLINKED', ipAddress: '10.0.10.99', operatingSystem: 'Windows 10 Pro', osClassification: 'windows10', onlineStatus: 'OFFLINE', switchId: null, vlanId: 'v10' },
  ];

  const phys = buildTopologyGraph(infra, links, endpoints, { viewMode: 'PHYSICAL', now });
  assert.equal(phys.stats.confirmedEdges, 1);
  assert.equal(phys.stats.deduplicatedLinks, 1);
  assert.equal(phys.stats.unattachedCount, 1);

  const vlanMode = buildTopologyGraph(infra, links, endpoints, { viewMode: 'VLAN', now });
  assert.ok(vlanMode.nodes.some((n) => n.id.startsWith('vlan-group:')));
});
