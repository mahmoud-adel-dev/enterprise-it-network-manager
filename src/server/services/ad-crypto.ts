import 'server-only';
import {
  openVersionedSecret,
  reencryptVersionedSecret,
  sealVersionedSecret,
} from '@/lib/key-vault';

const AD_PASSWORD_CONTEXT = 'ad.service_account_password.v1';

export function encryptAdPassword(plainText: string): string {
  return sealVersionedSecret(plainText, 'ad-credentials', AD_PASSWORD_CONTEXT);
}

export function decryptAdPassword(encryptedBlob: string): string {
  return openVersionedSecret(encryptedBlob, 'ad-credentials', AD_PASSWORD_CONTEXT).plaintext;
}

export function rotateAdPasswordEnvelope(encryptedBlob: string): string {
  return reencryptVersionedSecret(encryptedBlob, 'ad-credentials', AD_PASSWORD_CONTEXT).rotated;
}
