import 'server-only';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, like, or } from 'drizzle-orm';
import ldap from 'ldapjs';
import fs from 'node:fs';
import { recordSystemEvent } from '@/server/services/audit';
import { decryptAdPassword } from '@/server/services/ad-crypto';
import {
  baseDnToDomain,
  domainToBaseDn,
  isIpv4Address,
  normalizeAdminBindUsername,
} from '@/lib/ad-config-helpers';

const AD_PASSWORD_SETTING_KEY = 'ad.service_account_password';

function parseLdapTimestamp(ldapDateStr: string | undefined): Date | null {
  if (!ldapDateStr) return null;
  const match = ldapDateStr.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!match) return null;
  const [, y, m, d, h, min, s] = match;
  return new Date(Date.UTC(+y!, +m! - 1, +d!, +h!, +min!, +s!));
}

function parseWindowsFileTime(fileTimeStr: string | undefined): Date | null {
  if (!fileTimeStr || fileTimeStr === '0') return null;
  const intervals = BigInt(fileTimeStr);
  const ms = Number((intervals - BigInt('116444736000000000')) / BigInt(10000));
  return new Date(ms);
}

export async function getActiveDirectoryConfig() {
  return db.select().from(schema.adConfiguration).where(eq(schema.adConfiguration.id, 'singleton')).get();
}

export async function getStoredAdPassword(): Promise<string | null> {
  const row = await db
    .select({ value: schema.appSettings.value })
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, AD_PASSWORD_SETTING_KEY))
    .get();

  if (row?.value) {
    try {
      return decryptAdPassword(row.value);
    } catch {
      // Fallback to env if encrypted blob cannot be opened (e.g. rotated secret)
    }
  }

  return process.env['AD_READONLY_PASSWORD'] || null;
}

export async function hasStoredAdPassword(): Promise<boolean> {
  const pw = await getStoredAdPassword();
  return Boolean(pw);
}

function createLdapClient(ldapEndpoint: string): ldap.Client {
  const isLdaps = ldapEndpoint.toLowerCase().startsWith('ldaps://');
  const caPath = process.env['AD_CA_FILE']?.trim();
  const ca = isLdaps && caPath ? fs.readFileSync(caPath) : undefined;
  return ldap.createClient({
    url: ldapEndpoint,
    ...(isLdaps ? { tlsOptions: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
    timeout: 15000,
    connectTimeout: 8000,
  });
}

interface LdapAttributePojo {
  type: string;
  values: string[];
}

interface LdapEntryPojo {
  objectName: string;
  attributes: LdapAttributePojo[];
}

async function discoverRootDse(client: ldap.Client): Promise<{
  defaultNamingContext?: string;
  domainFqdn?: string;
}> {
  return new Promise((resolve) => {
    client.search(
      '',
      {
        scope: 'base',
        filter: '(objectClass=*)',
        attributes: ['defaultNamingContext', 'rootDomainNamingContext'],
      },
      (err, res) => {
        if (err) {
          resolve({});
          return;
        }
        let defaultNamingContext: string | undefined;
        res.on('searchEntry', (entry) => {
          const pojo = entry.pojo as LdapEntryPojo;
          const attr = pojo.attributes.find(
            (a) => a.type.toLowerCase() === 'defaultnamingcontext'
          );
          if (attr?.values[0]) {
            defaultNamingContext = attr.values[0];
          }
        });
        res.on('error', () => resolve({ defaultNamingContext }));
        res.on('end', () => {
          const domainFqdn = defaultNamingContext
            ? baseDnToDomain(defaultNamingContext) ?? undefined
            : undefined;
          resolve({ defaultNamingContext, domainFqdn });
        });
      }
    );
  });
}

/**
 * Tests LDAP bind and discovers Base DN / Domain FQDN via RootDSE.
 */
export async function testAdConnection(params: {
  ldapEndpoint: string;
  username: string;
  password: string;
  domainFqdn?: string | null;
  baseDn?: string | null;
}): Promise<{
  success: boolean;
  discoveredBaseDn?: string;
  discoveredDomainFqdn?: string;
  error?: string;
}> {
  const endpoint = params.ldapEndpoint.trim();
  if (!/^ldaps?:\/\//i.test(endpoint)) {
    return { success: false, error: 'Invalid LDAP endpoint URL (must start with ldap:// or ldaps://).' };
  }

  const client = createLdapClient(endpoint);
  const bindUser = normalizeAdminBindUsername(params.username, params.domainFqdn);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: {
      success: boolean;
      discoveredBaseDn?: string;
      discoveredDomainFqdn?: string;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      try {
        client.unbind();
      } catch {
        // ignore unbind errors
      }
      resolve(result);
    };

    client.on('error', (err) => {
      finish({ success: false, error: err.message });
    });

    client.bind(bindUser, params.password, async (err) => {
      if (err) {
        finish({ success: false, error: `Authentication failed: ${err.message}` });
        return;
      }

      const rootDse = await discoverRootDse(client);
      const discoveredBaseDn =
        params.baseDn?.trim() ||
        rootDse.defaultNamingContext ||
        (params.domainFqdn ? domainToBaseDn(params.domainFqdn) ?? undefined : undefined);

      const discoveredDomainFqdn =
        (params.domainFqdn && !isIpv4Address(params.domainFqdn) ? params.domainFqdn : undefined) ||
        rootDse.domainFqdn ||
        (discoveredBaseDn ? baseDnToDomain(discoveredBaseDn) ?? undefined : undefined);

      finish({
        success: true,
        discoveredBaseDn,
        discoveredDomainFqdn,
      });
    });
  });
}

/**
 * Perform a full sync of computer objects from Active Directory.
 * Uses pagination to handle domains with >1000 computers.
 */
export async function syncAdComputers(): Promise<{ added: number; updated: number; removed: number; errors: string[] }> {
  const config = await getActiveDirectoryConfig();
  if (!config?.enabled || !config.ldapEndpoint || !config.serviceAccountUsername) {
    throw new Error('Active Directory integration is not fully configured or enabled.');
  }

  const password = await getStoredAdPassword();
  if (!password) {
    throw new Error('Administrator password is not configured. Please enter it in AD Settings.');
  }

  if (!/^ldaps?:\/\//i.test(config.ldapEndpoint)) {
    throw new Error('Invalid LDAP endpoint URL.');
  }

  const client = createLdapClient(config.ldapEndpoint);
  const bindUser = normalizeAdminBindUsername(config.serviceAccountUsername, config.domainFqdn);

  return new Promise((resolve, reject) => {
    let rejected = false;
    client.on('error', (clientErr) => {
      if (!rejected) {
        rejected = true;
        reject(new Error(`LDAP connection error: ${clientErr.message}`));
      }
    });

    client.bind(bindUser, password, async (err) => {
      if (err) {
        try {
          client.unbind();
        } catch {}
        return reject(new Error(`LDAP bind failed: ${err.message}`));
      }

      // Auto-resolve Base DN & Domain FQDN from RootDSE if missing (e.g. when user entered only DC IP)
      let effectiveBaseDn = config.baseDn?.trim() || '';
      let effectiveDomain = config.domainFqdn?.trim() || '';
      if (!effectiveBaseDn || isIpv4Address(effectiveDomain)) {
        const rootDse = await discoverRootDse(client);
        if (!effectiveBaseDn && rootDse.defaultNamingContext) {
          effectiveBaseDn = rootDse.defaultNamingContext;
        }
        if (rootDse.domainFqdn && (!effectiveDomain || isIpv4Address(effectiveDomain))) {
          effectiveDomain = rootDse.domainFqdn;
        }
        if (effectiveBaseDn || effectiveDomain) {
          await db
            .update(schema.adConfiguration)
            .set({
              ...(effectiveBaseDn ? { baseDn: effectiveBaseDn } : {}),
              ...(effectiveDomain ? { domainFqdn: effectiveDomain } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.adConfiguration.id, 'singleton'));
        }
      }

      const targetDn = config.computerOu?.trim() || effectiveBaseDn;
      if (!targetDn) {
        try {
          client.unbind();
        } catch {}
        return reject(new Error('Could not determine Base DN from Domain Controller. Specify Base DN in Advanced Settings.'));
      }

      const computers: LdapEntryPojo[] = [];
      const opts: ldap.SearchOptions = {
        filter: '(&(objectClass=computer)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
        scope: 'sub',
        attributes: [
          'dn',
          'samaccountname',
          'dNSHostName',
          'operatingSystem',
          'lastLogonTimestamp',
          'whenCreated',
          'userAccountControl',
        ],
        paged: true,
        sizeLimit: 1000,
      };

      try {
        client.search(targetDn, opts, (searchErr, res) => {
          if (searchErr) {
            client.unbind();
            return reject(searchErr);
          }

          res.on('searchEntry', (entry) => {
            computers.push(entry.pojo);
          });

          let searchFailed = false;
          res.on('error', (resErr) => {
            searchFailed = true;
            client.unbind();
            reject(resErr);
          });

          res.on('end', async (result) => {
            if (searchFailed) return;
            if (result?.status !== 0) {
              client.unbind();
              return reject(new Error('LDAP search did not complete successfully.'));
            }
            client.unbind();

            let added = 0;
            let updated = 0;
            const errors: string[] = [];

            const existing = await db.select({ dn: schema.adComputers.distinguishedName }).from(schema.adComputers);
            const existingDns = new Set(existing.map((e) => e.dn.toLowerCase()));

            for (const c of computers) {
              const dn = c.objectName;
              if (!dn) continue;

              const getAttr = (name: string) =>
                c.attributes.find((a) => a.type.toLowerCase() === name.toLowerCase())?.values[0];

              const samAccountName = getAttr('sAMAccountName');
              const dnsHostname = getAttr('dNSHostName');
              const operatingSystem = getAttr('operatingSystem');
              const lastLogonTimestamp = getAttr('lastLogonTimestamp');
              const whenCreated = getAttr('whenCreated');
              const uac = getAttr('userAccountControl');

              if (!samAccountName) continue;

              const isEnabled = uac ? (parseInt(uac, 10) & 2) === 0 : true;

              const dnParts = dn.split(',').map((p: string) => p.trim());
              const ouParts = dnParts.filter((p: string) => p.toUpperCase().startsWith('OU='));
              const organizationalUnit = ouParts.length > 0 ? ouParts.join(',') : null;

              try {
                let correlatedDeviceId: string | undefined;
                if (dnsHostname) {
                  const hostname = dnsHostname.split('.')[0]!.toLowerCase();
                  const matchedDevice = await db
                    .select({ id: schema.devices.id })
                    .from(schema.devices)
                    .where(
                      or(
                        like(schema.devices.fqdn, `${hostname}.%`),
                        eq(schema.devices.hostname, hostname)
                      )
                    )
                    .get();
                  if (matchedDevice) correlatedDeviceId = matchedDevice.id;
                }

                if (existingDns.has(dn.toLowerCase())) {
                  await db
                    .update(schema.adComputers)
                    .set({
                      samAccountName,
                      dnsHostname,
                      operatingSystem,
                      enabled: isEnabled,
                      lastLogon: parseWindowsFileTime(lastLogonTimestamp),
                      organizationalUnit,
                      correlatedDeviceId,
                      lastSyncAt: new Date(),
                    })
                    .where(eq(schema.adComputers.distinguishedName, dn));
                  updated++;
                } else {
                  await db.insert(schema.adComputers).values({
                    distinguishedName: dn,
                    samAccountName,
                    dnsHostname,
                    operatingSystem,
                    enabled: isEnabled,
                    lastLogon: parseWindowsFileTime(lastLogonTimestamp),
                    whenCreated: parseLdapTimestamp(whenCreated),
                    organizationalUnit,
                    correlatedDeviceId,
                  });
                  added++;
                }
              } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : 'Unknown sync error';
                errors.push(`Failed to sync ${dn}: ${msg}`);
              }
            }

            await db
              .update(schema.adConfiguration)
              .set({ connectionVerifiedAt: new Date(), updatedAt: new Date() })
              .where(eq(schema.adConfiguration.id, 'singleton'));

            await recordSystemEvent({
              event: 'AD_SYNC_COMPLETED',
              metadata: { added, updated, total: computers.length },
            });

            resolve({ added, updated, removed: 0, errors });
          });
        });
      } catch (err) {
        client.unbind();
        reject(err);
      }
    });
  });
}
