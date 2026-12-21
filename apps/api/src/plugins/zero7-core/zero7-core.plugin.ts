import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { posPermissions } from './pos-permissions';
import { securityHeaders } from './security-headers';
import { shopChannelGuard } from './shop-channel-guard';

/**
 * Base plugin of zero-7: security headers, channel guard of the shop API (ADR-0007), the
 * point-of-sale permissions and shared settings. Domain features live in their own plugins
 * under src/plugins/ or in their own services (ADR-0008).
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
  configuration: (config) => {
    config.authOptions.customPermissions = [
      ...(config.authOptions.customPermissions ?? []),
      ...posPermissions,
    ];
    config.apiOptions.middleware.push({ route: '/', handler: securityHeaders, beforeListen: true });
    config.apiOptions.middleware.push({
      // With a leading slash, otherwise the route does not match in Express
      route: `/${config.apiOptions.shopApiPath}`,
      handler: shopChannelGuard,
      beforeListen: true,
    });
    return config;
  },
})
export class Zero7CorePlugin {}
