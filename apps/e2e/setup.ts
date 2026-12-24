import { chromium, type FullConfig } from '@playwright/test';
import { API, LOCAL } from './playwright.config.js';

/**
 * Test data on top of the base data (populate) and the sample stock (zero7ctl stock import
 * --sample): six of its products are released to the shop channel (ADR-0007), found by code
 * so that a test installation's own drafts stay unpublished. Idempotent.
 * Runs inside the browser on the API origin: same host rules and cookie session as the tests.
 */
export default async function setup(config: FullConfig) {
  const password = process.env.ADMIN_PW;
  if (!password) throw new Error('set ADMIN_PW to the superadmin password of the stack');
  const browser = await chromium.launch(config.projects[0]?.use.launchOptions);
  try {
    const page = await (await browser.newContext({ ignoreHTTPSErrors: LOCAL })).newPage();
    // An empty document on the API origin (served by the test, never by the API): the API's
    // own pages forbid scripts to connect anywhere.
    await page.route(`${API}/e2e-setup`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>setup</title>' }),
    );
    await page.goto(`${API}/e2e-setup`);
    await page.evaluate(async (password) => {
      const gql = async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
        const response = await fetch('/admin-api', {
          method: 'POST',
          redirect: 'error', // the password goes to the confirmed origin only
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables }),
        });
        const body = (await response.json()) as { data: T; errors?: Array<{ message: string }> };
        if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
        return body.data;
      };
      await gql(
        'mutation($p: String!) { login(username: "superadmin", password: $p) { __typename } }',
        { p: password },
      );
      const { channels } = await gql<{
        channels: { items: Array<{ id: string; code: string; token: string }> };
      }>('{ channels { items { id code token } } }');
      const shop = channels.items.find((c) => c.code === 'shop');
      if (!shop) throw new Error('no shop channel (run populate first)');
      // One code per product of the sample stock (Wollfleece-Overall, Merino-Body, ...).
      const codes = [
        '2900000000018',
        '2900000000049',
        '2900000000070',
        '2900000000117',
        '2900000000148',
        '2900000000179',
      ];
      const { productVariants } = await gql<{
        productVariants: { items: Array<{ productId: string }> };
      }>(
        'query($s: [String!]) { productVariants(options: { filter: { sku: { in: $s } } }) { items { productId } } }',
        { s: codes },
      );
      if (productVariants.items.length !== codes.length)
        throw new Error('sample products missing (run zero7ctl stock import --sample)');
      await gql(
        'mutation($c: ID!, $i: [ID!]!) { assignProductsToChannel(input: { channelId: $c, productIds: $i }) { id } }',
        { c: shop.id, i: productVariants.items.map((v) => v.productId) },
      );
      // The search index updates in a job: wait until the shop finds what the tests buy.
      for (let attempt = 0; ; attempt++) {
        const response = await fetch('/shop-api', {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'vendure-token': shop.token },
          body: JSON.stringify({
            query: '{ search(input: { term: "Overall", take: 1, inStock: true }) { totalItems } }',
          }),
        });
        const body = (await response.json()) as { data?: { search: { totalItems: number } } };
        if ((body.data?.search.totalItems ?? 0) > 0) break;
        if (attempt === 60) throw new Error('the shop search index stays empty');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }, password);
  } finally {
    await browser.close();
  }
}
