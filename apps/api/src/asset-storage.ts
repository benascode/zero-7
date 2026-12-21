import { configureS3AssetStorage } from '@vendure/asset-server-plugin';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { env } from './env';

/**
 * S3-compatible storage for product images. Works unchanged with AWS S3, Google Cloud Storage
 * (interop/HMAC), SeaweedFS, Ceph and others. Without static keys the default credential chain
 * applies (environment variables, web identity token, instance role).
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
