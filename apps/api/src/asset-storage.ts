import { configureS3AssetStorage } from '@vendure/asset-server-plugin';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { env } from './env';

/**
 * S3-kompatibler Speicher für Produktbilder. Funktioniert unverändert mit
 * AWS S3, Google Cloud Storage (Interop/HMAC), MinIO, Ceph und anderen.
 * Ohne statische Schlüssel greift die Standard-Credential-Kette
 * (Umgebungsvariablen, Web-Identity-Token, Instanz-Rolle).
 */
export function s3AssetStorage() {
  const credentials =
    env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
      : defaultProvider();

  return configureS3AssetStorage({
    bucket: env.S3_BUCKET ?? '',
    credentials,
    nativeS3Configuration: {
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    },
  });
}
