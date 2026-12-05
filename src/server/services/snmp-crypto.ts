import 'server-only';
import {
  openVersionedSecret,
  reencryptVersionedSecret,
  sealVersionedSecret,
} from '@/lib/key-vault';
import { isEncryptedSecretEnvelope } from '@/lib/security-integrity';

export function encryptSnmpCommunity(community: string, managementIp: string): string {
  return sealVersionedSecret(
    community,
    'snmp-credentials',
    `snmp.community:${managementIp.trim()}`,
  );
}

export function decryptSnmpCommunity(blob: string, managementIp: string): string {
  // Handle legacy plaintext rows explicitly without throwing on unmigrated data
  if (isEncryptedSecretEnvelope(blob) === 'plaintext') {
    return blob;
  }
  return openVersionedSecret(
    blob,
    'snmp-credentials',
    `snmp.community:${managementIp.trim()}`,
  ).plaintext;
}

export function encryptSnmpV3Secret(secret: string, credId: string, field: 'community' | 'auth_key' | 'priv_key'): string {
  return sealVersionedSecret(secret, 'snmp-credentials', `snmp.cred:${credId}:${field}`);
}

export function decryptSnmpV3Secret(blob: string, credId: string, field: 'community' | 'auth_key' | 'priv_key'): string {
  if (isEncryptedSecretEnvelope(blob) === 'plaintext') {
    return blob;
  }
  return openVersionedSecret(blob, 'snmp-credentials', `snmp.cred:${credId}:${field}`).plaintext;
}

export function rotateSnmpCommunityEnvelope(blob: string, managementIp: string): string {
  return reencryptVersionedSecret(
    blob,
    'snmp-credentials',
    `snmp.community:${managementIp.trim()}`,
  ).rotated;
}
