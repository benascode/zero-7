import { isError, shopApi, ShopApiError } from './vendure';

/** Customer accounts (Vendure shop API). Errors carry Vendure's errorCode for the texts. */

export interface Customer {
  firstName: string;
  lastName: string;
  emailAddress: string;
  orders: { code: string; orderPlacedAt: string | null; state: string; totalWithTax: number }[];
}

function check(result: unknown): void {
  if (isError(result)) throw new ShopApiError(result.message ?? result.errorCode, result.errorCode);
}

export async function activeCustomer(): Promise<Customer | null> {
  const data = await shopApi<{
    activeCustomer: (Omit<Customer, 'orders'> & { orders: { items: Customer['orders'] } }) | null;
  }>(
    `query Me {
      activeCustomer {
        firstName lastName emailAddress
        orders(options: { take: 20, sort: { orderPlacedAt: DESC }, filter: { active: { eq: false } } }) {
          items { code orderPlacedAt state totalWithTax }
        }
      }
    }`,
  );
  const c = data.activeCustomer;
  return c ? { ...c, orders: c.orders.items } : null;
}

const RESULT = `{ __typename ... on ErrorResult { errorCode message } }`;

export async function login(username: string, password: string): Promise<void> {
  const data = await shopApi<{ login: unknown }>(
    `mutation L($u: String!, $p: String!) { login(username: $u, password: $p, rememberMe: true) ${RESULT} }`,
    { u: username, p: password },
  );
  check(data.login);
}

export async function logout(): Promise<void> {
  await shopApi(`mutation { logout { success } }`);
}

export async function register(
  input: {
    emailAddress: string;
    firstName: string;
    lastName: string;
    password: string;
  },
  languageCode?: string,
): Promise<void> {
  const data = await shopApi<{ registerCustomerAccount: unknown }>(
    `mutation R($input: RegisterCustomerInput!) { registerCustomerAccount(input: $input) ${RESULT} }`,
    { input },
    languageCode,
  );
  check(data.registerCustomerAccount);
}

/** Confirms the e-mail address with the token from the mail; signs the customer in. */
export async function verify(token: string): Promise<void> {
  const data = await shopApi<{ verifyCustomerAccount: unknown }>(
    `mutation V($t: String!) { verifyCustomerAccount(token: $t) ${RESULT} }`,
    { t: token },
  );
  check(data.verifyCustomerAccount);
}

/** The language decides the language of the mail and of its link. */
export async function requestPasswordReset(
  emailAddress: string,
  languageCode?: string,
): Promise<void> {
  const data = await shopApi<{ requestPasswordReset: unknown }>(
    `mutation Q($e: String!) { requestPasswordReset(emailAddress: $e) ${RESULT} }`,
    { e: emailAddress },
    languageCode,
  );
  check(data.requestPasswordReset);
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const data = await shopApi<{ resetPassword: unknown }>(
    `mutation P($t: String!, $p: String!) { resetPassword(token: $t, password: $p) ${RESULT} }`,
    { t: token, p: password },
  );
  check(data.resetPassword);
}

export async function confirmEmailChange(token: string): Promise<void> {
  const data = await shopApi<{ updateCustomerEmailAddress: unknown }>(
    `mutation E($t: String!) { updateCustomerEmailAddress(token: $t) ${RESULT} }`,
    { t: token },
  );
  check(data.updateCustomerEmailAddress);
}
