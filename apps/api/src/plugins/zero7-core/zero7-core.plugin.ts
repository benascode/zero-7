import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { securityHeaders } from './security-headers';
import { shopChannelGuard } from './shop-channel-guard';

/**
 * Basis-Plugin von zero-7: Sicherheits-Header, Kanal-Schutz der Shop-API (ADR-0007) und
 * gemeinsame Einstellungen.
 * Fachliche Erweiterungen (Kasse, Kassenjournal, Click & Collect) folgen
 * als eigene Plugins unter src/plugins/.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
  configuration: (config) => {
    config.apiOptions.middleware.push({ route: '/', handler: securityHeaders, beforeListen: true });
    config.apiOptions.middleware.push({
      // Mit führendem Schrägstrich, sonst greift die Route in Express nicht
      route: `/${config.apiOptions.shopApiPath}`,
      handler: shopChannelGuard,
      beforeListen: true,
    });
    return config;
  },
})
export class Zero7CorePlugin {}
