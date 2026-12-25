<p align="center">
  <img src=".github/assets/banner.svg" alt="zero-7 - online shop and till app in front of the Vendure commerce core and the inventory, point-of-sale and notification services, connected by NATS JetStream, deployable to AWS, Azure, GCP, OpenShift and Docker Compose" width="100%">
</p>

<p align="center">
  <a href="https://github.com/benascode/zero-7/actions/workflows/ci.yml"><img src="https://github.com/benascode/zero-7/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node.js-26.15-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 26.15"></a>
  <a href="https://pnpm.io/"><img src="https://img.shields.io/badge/pnpm-12.30.1-F69220?logo=pnpm&logoColor=white" alt="pnpm 12.30.1"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/typescript-6.0-3178C6?logo=typescript&logoColor=white" alt="TypeScript 6.0"></a>
  <a href="https://go.dev/"><img src="https://img.shields.io/badge/go-1.27.5-00ADD8?logo=go&logoColor=white" alt="Go 1.27.5"></a>
</p>

<p align="center">
  <a href="https://vendure.io/"><img src="https://img.shields.io/badge/vendure-3.9.0-17C1FF" alt="Vendure 3.9.0"></a>
  <a href="https://nestjs.com/"><img src="https://img.shields.io/badge/nestjs-12-E0234E?logo=nestjs&logoColor=white" alt="NestJS 12"></a>
  <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=black" alt="React 19"></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/postgresql-19-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 19"></a>
  <a href="https://nats.io/"><img src="https://img.shields.io/badge/nats-JetStream-27AAE1?logo=natsdotio&logoColor=white" alt="NATS JetStream"></a>
  <a href="https://kubernetes.io/"><img src="https://img.shields.io/badge/kubernetes-1.37%20%7C%20OpenShift-326CE5?logo=kubernetes&logoColor=white" alt="Kubernetes 1.37 and OpenShift"></a>
  <a href="https://opentofu.org/"><img src="https://img.shields.io/badge/opentofu-1.13.13-FFDA18?logo=opentofu&logoColor=black" alt="OpenTofu 1.13.13"></a>
  <a href="https://github.com/features/actions"><img src="https://img.shields.io/badge/github%20actions-CI-2088FF?logo=githubactions&logoColor=white" alt="GitHub Actions"></a>
  <a href="https://docs.gitlab.com/ci/"><img src="https://img.shields.io/badge/gitlab%20ci-fallback-FC6D26?logo=gitlab&logoColor=white" alt="GitLab CI fallback"></a>
</p>

# zero-7

Inventory, point of sale, online shop and website for **zero-7**, a children's store in Zurich. Built only on
free open source. Vendure is the commerce core; inventory, point of sale and notifications run as separate
services that talk through NATS JetStream. The platform is **cloud-neutral**: the same images run on AWS, Azure,
Google Cloud, OpenShift or a single host with Docker Compose.

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Operations](#operations)
- [Continuous integration](#continuous-integration)
- [Security](#security)
- [Design notes](#design-notes)
- [Limitations](#limitations)
- [Development](#development)
- [License](#license)

## Features

- **Online shop and website** in German, English, French and Italian (Next.js, strict CSP with a nonce):
  catalogue by category and age, search, product pages with size/colour and availability, cart, checkout with
  click & collect, customer accounts (sign-up with e-mail confirmation, password reset, order history). The browser
  talks only to the shop; server rendering and server actions use the commerce API with the session in an httpOnly
  cookie. Online payment through Stripe (cards, TWINT, Apple Pay, Google Pay in Stripe's Payment Element, no card
  data in zero-7); a demo payment for demo installations. Contact, jobs, imprint, privacy policy and terms with the
  operator details from the settings (`STORE_*`). Products appear once released (assigned to the shop channel in
  the dashboard, ADR-0007); until a product has a photo the shop shows its own drawing of the article type.
- **Till app** for tablets and phones (PWA): every device paired with one register by a one-time code, cash sessions with float and counted cash, barcode scanning,
  receipts with server-side prices, cash only at the central register with rounding to 5 Rappen, daily closing
  (Z report). Discounts per line or receipt (percent or francs, always with a reason; cashiers up to
  `POS_DISCOUNT_LIMIT_PERCENT`, default 10 %, store management above), storno of a receipt of the open session and
  returns by receipt number with a choice of units: counter-receipts in the journal, stock booked back, the money
  refunded with the original payment method (cash only at the central register). Receipts as an 80 mm print view
  (seller with UID, VAT code per line and VAT per rate; VAT only with a VAT number `CHE-… MWST`) and by e-mail in
  the till's language (at most three mails per receipt; the address is kept only in the event on its way – POS outbox up to 7 days, NATS stream 30 days – and in the notification delivery log); copies of
  other registers only for store management. Card on a Stripe Terminal reader per register and TWINT by QR code
  (ADR-0009): the receipt is booked only after Stripe confirms the payment, storno and returns are paid back through
  Stripe; with Stripe test keys a simulated reader and test cards make a free demo. Without Stripe, card and TWINT
  are booked as paid on an external terminal. Books: one compound entry per closed session, downloaded per day or
  period as product-neutral CSV for any bookkeeping software (ADR-0012).
- **Stock app** in the same PWA: scan a barcode (hand scanner or the device camera), show the product, capture
  unknown products as drafts (quick capture) with own EAN-13 codes for products without a manufacturer code.
  Labels as PDF for A4 sheets (3 × 8, 70 × 37 mm: name, size/colour, price, EAN barcode) from scanned articles or a
  whole goods receipt. Stocktakes on phones and tablets: open (partial by category or brand, or full), count by
  scanning, check the differences, close, and the stocktake list as PDF and CSV with quantity, average purchase
  price and stock value per variant and totals per location.
- **Inventory service:** goods receipts, transfers between store and stock room, corrections with a reason
  (retries with the same request id book once), valuation at moving average, reorder list. Stocktakes: partial or
  full, several people count at once, the store manager closes with the difference list; bookings during the count
  are netted, a full stocktake blocks other staff bookings. Online orders are booked where the shop allocated the
  stock, and the shop never shows units of orders that are not booked yet as available.
- **Point-of-sale service:** gap-free receipt numbers, append-only cash journal with a hash chain and a verify
  endpoint, idempotent receipts (safe retries from the device).
- **Notification service:** order confirmations in four languages and reorder notices by e-mail, with a delivery
  log.
- **Draft and release:** products captured in the store are sellable at the till at once and show up online only
  after release (two Vendure channels, ADR-0007).
- **Scale on demand:** HPAs on Kubernetes; `zero7ctl compose autoscale` on a single host; `zero7ctl loadtest`
  simulates a peak sales day.

## How it works

```mermaid
flowchart LR
  shop[Online shop<br/>Next.js] -->|shop API| core
  till[Till & stock app<br/>React PWA] -->|admin API| core
  till -->|/pos| pos
  core[Commerce core<br/>Vendure + worker] --> bus((NATS JetStream))
  bus --> inv[inventory]
  bus --> pos[pos]
  bus --> noti[notification]
  inv --> bus
  pos --> bus
  core --- db1[(commerce DB)]
  inv --- db2[(inventory DB)]
  pos --- db3[(pos DB)]
  noti --- db4[(notification DB)]
  noti -->|SMTP| mail[Mail]
```

1. The shop reads the catalogue through the Vendure shop API (channel `shop`, released products only); the till
   and stock app use the admin API with a staff session (httpOnly cookie, same origin).
2. A sale at the till goes to the pos service. It takes prices from the commerce core, numbers the receipt,
   writes the cash journal and publishes `pos.receipt.completed`.
3. Every service writes its events into an **outbox** in the same transaction as its data. A relay publishes them
   to NATS JetStream; consumers deduplicate through an **inbox**. No service reads another service's database
   (ADR-0008).
4. The inventory service books the stock movement and mirrors the stock level back into Vendure; the
   notification service sends e-mails for order events and low stock.
5. Releases are rolled out by `zero7ctl deploy`: database setup and migrations first, then the apps.

## Quick start

The shop, till and dashboard on your own computer with demo data: install [Docker](https://docs.docker.com/get-docker/)
(Docker Desktop on macOS and Windows) and [`zero7ctl`](#install-zero7ctl), then:

```sh
zero7ctl compose setup   # once: settings, signed images, base data and fictional sample stock
zero7ctl compose trust   # once: the browsers trust the local certificates (macOS, Windows ask to confirm)
zero7ctl                 # menu: open shop, till and dashboard, copy the admin password, update
```

`setup` puts the stack into `./zero7` of the current folder. The shop is at <https://www.localhost>, the till at
<https://kasse.localhost>, the dashboard at <https://api.localhost/dashboard> and the mails of the stack at
<https://mail.localhost> (only on this computer). Details, real domains and the clusters:
[Deployment](#deployment).

## Requirements

Running a release needs only `zero7ctl` (above) and Docker: Docker runs the Compose target and checks the image
signatures (the pinned cosign image; an installed `cosign` is used instead). No other client for OpenShift and
Azure (`zero7ctl` has Kubernetes, Kustomize, Helm and the Azure SDK built in). For development and the IaC
alternative:

| Tool                | Version        | Needed for                                   |
| ------------------- | -------------- | -------------------------------------------- |
| Node.js             | 26.15 or later | apps and packages                            |
| pnpm                | 12.30.1        | workspace (`npm install -g pnpm@12.30.1`)    |
| Docker with Compose | current        | local infrastructure, images, Compose target |
| Go                  | 1.27.5         | building `zero7ctl`                          |
| OpenTofu            | 1.13 or later  | GCP and AWS infrastructure (`tofu/`)         |

## Configuration

Every app validates its settings at start (zod, fail fast). Templates:

| File                                             | For                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------- |
| `apps/api/.env.example`                          | commerce core: database, cookie secret, super admin, S3, NATS, payment            |
| `apps/{inventory,notification,pos}/.env.example` | services: port, database/schema, NATS, admin API URL, SMTP                        |
| `apps/shop/.env.example`                         | shop: public URLs, internal API URL, image host, Stripe key, operator             |
| `docker-compose/.env.example`                    | Compose target: host names, release, all secrets                                  |
| `kubernetes/overlays/openshift/*.env.example`    | OpenShift secrets (cloud overlays use the vault)                                  |
| `tofu/<cloud>/variables.tf`                      | cloud infrastructure (`api_allowed_cidrs`: admin networks for the Kubernetes API) |

Secrets never go into the repository: generate them with `zero7ctl secret`, keep `.env` files at mode 600, and
use the platform vault through External Secrets in the clouds.

### Shop operator and legal texts

`STORE_LEGAL_NAME` and `STORE_EMAIL` (required in production), `STORE_PHONE`, `STORE_UID` and
`STORE_REPRESENTATIVE` fill the imprint, contact and jobs pages and the operator in the privacy policy and terms.
The texts themselves (`legal` in `apps/shop/messages/*.json`) describe what the shop does: only necessary
cookies, Stripe for payments, servers in Switzerland, pickup within 7 days, 10-year retention. Have them checked
before going live and adjust exchange and return terms to the store's practice.

### Online payment

| Setting                  | Where        | Meaning                                                                    |
| ------------------------ | ------------ | -------------------------------------------------------------------------- |
| `STRIPE_SECRET_KEY`      | api (secret) | Stripe secret key; set = the shop offers card, TWINT, Apple and Google Pay |
| `STRIPE_WEBHOOK_SECRET`  | api (secret) | signing secret of the webhook `https://<api host>/payments/stripe`         |
| `STRIPE_PUBLISHABLE_KEY` | shop         | public key for the Payment Element                                         |
| `PAYMENT_DEMO`           | api          | `true`: demo payment without a provider (orders are paid at once)          |

Stripe's **test mode** costs nothing and takes no real money: create a free Stripe account, copy the test keys
(`pk_test_…`, `sk_test_…`) and add a webhook for the event `payment_intent.succeeded` (locally:
`stripe listen --forward-to localhost:3000/payments/stripe`). Test cards such as `4242 4242 4242 4242` and the
TWINT test flow then work end to end; switching to live keys is the only change for real payments. Without any
Stripe account, `PAYMENT_DEMO=true` places orders without payment (refused next to live Stripe keys). After
changing these settings, run the base data step once more (`populate.js`): it switches the payment methods of the
shop on or off. In Kubernetes the keys come from the optional secret `zero7-stripe`.

### Books of the till

Every closed session is one compound entry: cash, card and TWINT against revenue per VAT rate, rounding and the
cash difference. A session waits until Stripe has answered its refunds; a refund Stripe refuses later gets a
correcting entry of its own. Store management downloads the entries of a day or of a period (at most 366 days) as
product-neutral CSV under "Kassen"; the bookkeeping software imports it (ADR-0012). File format and import:
[`docs/operations/bookkeeping-export.md`](docs/operations/bookkeeping-export.md).

| Setting                               | Where | Meaning                                                                  |
| ------------------------------------- | ----- | ------------------------------------------------------------------------ |
| `BOOKKEEPING_ACCOUNT_CASH`            | pos   | cash account (default `1000`)                                            |
| `BOOKKEEPING_ACCOUNT_CARD` / `_TWINT` | pos   | clearing accounts of card and TWINT payments (default `1090`)            |
| `BOOKKEEPING_ACCOUNT_REVENUE`         | pos   | revenue, one line per VAT rate (default `3200`)                          |
| `BOOKKEEPING_ACCOUNT_ROUNDING`        | pos   | cash rounding (default `3800`)                                           |
| `BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE` | pos   | counted minus expected cash (default `3800`)                             |
| `BOOKKEEPING_ACCOUNT_REFUNDS_DUE`     | pos   | card/TWINT refunds Stripe refused, owed to the customer (default `2000`) |

The defaults follow the Swiss SME chart of accounts: check them with the fiduciary.

## Deployment

CI builds and scans the images on `main` and pushes them for amd64 and arm64 (e.g. Macs with Apple chips run them
natively) to `ghcr.io/benascode/zero-7/zero7-<app>:<git-sha>`, signed with cosign. Every option deploys these signed
images with `zero7ctl`:

| #   | Option                                                           | Infrastructure                                   | Deployed with                   |
| --- | ---------------------------------------------------------------- | ------------------------------------------------ | ------------------------------- |
| 1   | [Single host (Docker Compose)](#1-single-host-docker-compose)    | one computer with Docker (macOS, Linux, Windows) | `zero7ctl compose setup` / `up` |
| 2   | [OpenShift / OKD](#2-openshift--okd)                             | existing cluster (also APPUiO Cloud)             | `zero7ctl openshift setup`      |
| 3   | [Azure (AKS, Switzerland North)](#3-azure-aks-switzerland-north) | created by `zero7ctl` (or `tofu/azure`)          | `zero7ctl azure setup`          |
| 4   | [GCP (GKE, Zurich)](#4-gcp-gke-zurich)                           | `tofu/gcp`                                       | `zero7ctl deploy gcp`           |
| 5   | [AWS (EKS, Zurich)](#5-aws-eks-zurich)                           | `tofu/aws`                                       | `zero7ctl deploy aws`           |
| 6   | [CI/CD (GitHub Actions)](#6-cicd-github-actions)                 | the clusters of options 2 to 5                   | workflow **Release** and GitOps |

### Install zero7ctl

`zero7ctl` is one file. These commands put the latest release into a folder that is already in the `PATH`, so
`zero7ctl` works in every terminal and folder. Run them again to install a newer release.

macOS (Apple chip; on an Intel Mac use `zero7ctl-darwin-amd64`):

```sh
new=$(mktemp -d) &&
  curl -fsSLo "$new/zero7ctl" https://github.com/benascode/zero-7/releases/latest/download/zero7ctl-darwin-arm64 &&
  sudo mkdir -p /usr/local/bin &&
  sudo install -m 0755 "$new/zero7ctl" /usr/local/bin/zero7ctl &&
  rm -rf "$new" &&
  zero7ctl --version
```

Linux (on ARM use `zero7ctl-linux-arm64`):

```sh
new=$(mktemp -d) &&
  curl -fsSLo "$new/zero7ctl" https://github.com/benascode/zero-7/releases/latest/download/zero7ctl-linux-amd64 &&
  sudo mkdir -p /usr/local/bin &&
  sudo install -m 0755 "$new/zero7ctl" /usr/local/bin/zero7ctl &&
  rm -rf "$new" &&
  zero7ctl --version
```

Windows, in PowerShell without administrator rights (on ARM use `zero7ctl-windows-arm64.exe`):

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $new = "$env:TEMP\zero7ctl.exe"
  Invoke-WebRequest -UseBasicParsing -OutFile $new `
    https://github.com/benascode/zero-7/releases/latest/download/zero7ctl-windows-amd64.exe
  Move-Item -Force $new "$env:LOCALAPPDATA\Microsoft\WindowsApps\zero7ctl.exe"
  zero7ctl --version
}
```

`zero7ctl update` replaces the program itself; in `/usr/local/bin` (owned by root) it installs with `sudo` and may
ask for your password. To check a download by hand, fetch `checksums.txt` and `checksums.txt.sigstore.json` of the
release, then: `cosign verify-blob --key go/internal/deploy/cosign.pub --bundle checksums.txt.sigstore.json
--rekor-threshold=0 --timestamp-threshold=0 checksums.txt` and compare `shasum -a 256` of the file with its line in
`checksums.txt` (e.g. `zero7ctl-darwin-arm64`).

From a repository checkout: `go -C go build -o ~/bin/zero7ctl ./cmd/zero7ctl` (a development build, it works on the
files of the checkout).

**Tab completion:** `zero7ctl completion install` turns it on for zsh, bash or fish (new terminals); PowerShell:
`zero7ctl completion powershell --help`. Commands are quiet; `--verbose` shows every step (image digests, compose
commands and their output).

### 1. Single host (Docker Compose)

One computer with Docker (Docker Desktop on macOS and Windows). Caddy terminates TLS: Let's Encrypt for a real
domain, its own CA for `*.localhost`. A release of `zero7ctl` carries the stack files of its commit and deploys that
commit's signed images: no repository checkout needed.

1. [Install `zero7ctl`](#install-zero7ctl) and start Docker.
2. Go to the folder that should hold the stack and run `zero7ctl compose setup`. It asks for store name, e-mail and
   domain, writes the stack to `./zero7` (settings with new secrets in `docker-compose/.env`), checks the image
   signatures, starts the stack and loads the base data. On `localhost` it adds the fictional sample stock. Later
   commands find the stack from any folder.
3. `localhost` only: `zero7ctl compose trust` makes the browsers trust the local certificates (macOS and Windows ask
   to confirm). Chrome still warns? Turn on _Use imported local certificates from your operating system_ under
   `chrome://certificate-manager/localcerts`, then `chrome://restart`. On Linux, import the file it writes in the
   browser.
4. `zero7ctl compose open`: shop <https://www.localhost>, till <https://kasse.localhost>, dashboard
   <https://api.localhost/dashboard> (user `superadmin`, `zero7ctl compose password` copies the password), and
   Mailpit with every mail of the stack at <https://mail.localhost>.
5. Optional: `zero7ctl compose configure` sets up a real mail server (test mail first) and the Stripe test keys.
   `zero7ctl user add` adds staff users (see [Staff users](#operations)). A stack without mail (e.g. of v1.0) gets a
   hint to run `compose configure` after `up`; an `up` on new, empty volumes points to `compose seed`.

Started without arguments, `zero7ctl` shows a menu; every entry is also a command:

| Command                                                  | Does                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `zero7ctl compose setup`                                 | first start: `init`, `up` and `seed` in one step                                          |
| `zero7ctl compose up`                                    | checks the signatures, then starts or updates the stack with the release images           |
| `zero7ctl compose seed`                                  | base data (populate); on `localhost` also the sample stock, released to the shop          |
| `zero7ctl compose open`, `password`                      | opens shop, till and dashboard; copies the `superadmin` password (never printed)          |
| `zero7ctl compose trust [--remove]`                      | `localhost` only: trusts Caddy's local CA (macOS keychain, Windows store; Linux: a file)  |
| `zero7ctl compose configure`                             | mail (Mailpit, SMTP with test mail, or off) and Stripe keys; restarts the stack           |
| `zero7ctl user add`                                      | a staff user with the role `verkauf`, `lager` or `filialleitung`                          |
| `zero7ctl user password <e-mail>`, `remove <e-mail>`     | new password to the clipboard (never printed); removes a staff user after confirmation    |
| `zero7ctl compose status`, `logs [-f] [service]`, `down` | containers, logs, stop (data and settings stay)                                           |
| `zero7ctl compose move <folder>`                         | moves the stack to another folder; the data (Docker volumes) stays                        |
| `zero7ctl compose teardown`                              | removes containers, all data, the CA trust and the stack folder (asks to type `delete`)   |
| `zero7ctl update`                                        | replaces `zero7ctl` with the latest release (signed checksums checked), then `compose up` |
| `zero7ctl completion install`                            | tab completion in zsh, bash or fish                                                       |

Good to know:

- **Domains:** `localhost` (the default) gives `www.`, `api.` and `kasse.localhost` on this computer only (Caddy
  listens on the loopback address), demo payment on and mail to Mailpit. A real domain gets Let's Encrypt, no demo
  payment, no sample stock and no mail until `compose configure` (point the three DNS names to the host first).
- **Payment:** without Stripe keys the till books card and TWINT as paid on an external terminal, and the shop uses
  the demo payment. With the Stripe test keys the till shows test cards and the TWINT QR code.
- **Till:** every device is exactly one register (pairing code from store management under "Kassen"). Store
  management can unpair a device or switch it to another register while the register is closed.
- **One stack per computer** (Docker project `zero7`): when `init` finds the data of another one, it stops;
  `--adopt <its .env>` keeps that data, `--delete-old-data` deletes it. Stacks of v1.0 (`~/zero7`, project
  `zero7-prod`) keep working: `compose up` moves their data to the new volumes once; `compose move` puts them where
  you want.
- **From a repository checkout** (development build) the same commands work on `docker-compose/` of the checkout,
  with `--tag <git-sha>` for `setup` and `up`.

**Scaling:** `zero7ctl compose autoscale` scales api, shop, worker and the services between their minimum and maximum
(target: 70 % of one CPU core per replica, Caddy balances); on a Linux server it runs as the systemd unit
`docker-compose/zero7-autoscale.service`. The limit is the CPU of the one host. Details: [`docs/operations/load-and-scaling.md`](docs/operations/load-and-scaling.md).

### 2. OpenShift / OKD

An existing OpenShift 4.x or OKD cluster, also a managed one with a quota such as APPUiO Cloud. Everything runs in
it: PostgreSQL (CloudNativePG when its operator is installed, else a StatefulSet) and S3 storage with SeaweedFS.

1. Install [`zero7ctl`](#install-zero7ctl) (no `oc` needed) and sign in: `zero7ctl openshift login` asks for the
   token, hidden, then for the API address (`https://api.<cluster>:6443`). On APPUiO Cloud: _Copy login command_ in
   the console and paste the whole `oc login --token=… --server=…` line at the token prompt: it takes both from it.
   The login stays in a file of its own (mode 0600) in the user config folder and wins over `KUBECONFIG`;
   `zero7ctl openshift logout` removes it.
2. `zero7ctl openshift setup --email shop@example.ch`: asks for store name and domain (default: the cluster's
   route domain, hosts `zero7-www.`, `zero7-api.`, `zero7-kasse.`), writes manifests and new secrets to
   `./zero7-openshift`, creates the namespace `zero7`, deploys the signed release, loads the base data and the
   sample stock. On APPUiO Cloud it adds the components `appuio` and `small-quota` and waits up to 30 minutes for the
   rollout (the quota holds one release at a time).
3. Open the URLs it prints; `zero7ctl openshift password` copies the `superadmin` password to the clipboard. Keep
   the folder: it holds the secrets, and `openshift setup` run again updates the installation with them.
4. Remove everything: `zero7ctl openshift teardown` deletes the namespace with all data and the folder.

Mail stays off and the shop uses the demo payment. For a real installation (own domain, SMTP, Stripe, Vault or
OpenBao for the secrets, GitOps) edit the overlay as described in [`kubernetes/README.md`](kubernetes/README.md).

**Scaling:** a HorizontalPodAutoscaler per service (e.g. api and shop 2 to 10 pods at 70 % CPU). More nodes come
from the cluster's own autoscaling (MachineAutoscaler), if its operator set it up. With `small-quota` every workload
stays at one pod; `zero7ctl capacity openshift --tag <git-sha>` adds up the requests to compare with the quota.

### 3. Azure (AKS, Switzerland North)

`zero7ctl azure setup` creates AKS, PostgreSQL Flexible Server and Key Vault (with a customer-managed disk key) in an
existing resource group, installs the cluster add-ons and deploys the signed release. SeaweedFS in the cluster stores
the images (Azure Blob does not speak S3). No `az`, `tofu`, `kubectl`, `kubelogin` or `helm` needed: `zero7ctl`
deploys an ARM template through the Azure SDK, and Azure keeps the state (no state storage account).

1. **Rights:** the account (or service principal) needs _Owner_ (or _Contributor_ plus _User Access
   Administrator_) on the resource group: setup assigns roles. An owner of the group grants it, e.g. in the portal
   (_Access control (IAM)_) or in Cloud Shell:
   `az role assignment create --assignee <principal-id> --role Owner --scope /subscriptions/<sub>/resourceGroups/<rg>`.
2. **Setup:** `zero7ctl azure setup --resource-group <rg> --email shop@example.ch --domain shop.example.ch`. It
   signs in with a code for the browser (a service principal: `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`,
   `AZURE_TENANT_ID`), picks the subscription, asks the remaining questions and shows the planned changes (what-if);
   type `yes` to create them (about 15 minutes; without a terminal `--yes`). It checks the image signatures first,
   so a wrong tag costs nothing. The Kubernetes API accepts only the address this computer goes out with, the Key
   Vault also the cluster's subnet and trusted Azure services (`--allowed-address 203.0.113.10/32` for another
   address). One setup per resource group. Answers (also `--sample`), manifests and secrets stay in
   `./zero7-azure`; run setup again to update or to resume (it refuses another subscription or resource group).
3. **DNS:** setup prints the three A records (`www.`, `api.`, `kasse.` to the Gateway address) and waits up to 30
   minutes until `api.` resolves and answers over HTTPS (cert-manager, Let's Encrypt); then it loads the base data
   and the sample stock (`--sample=false` without it) and prints the URLs. Check that `www.` and `kasse.` resolve too.
4. **Sign in:** `zero7ctl azure password` copies the `superadmin` password to the clipboard. Mail stays off and the
   shop uses the demo payment.
5. **Rotate secrets (yearly):** the Key Vault secrets are due one year after setup (an expired secret is still
   served, so nothing stops; setup warns 30 days ahead). `zero7ctl azure rotate` writes new database, NATS, S3,
   cookie and `superadmin` passwords into the Key Vault and the database server, lets External Secrets read them at
   once, sets the database logins, restarts NATS and SeaweedFS, then the services, and gives `superadmin` its new
   password. Nothing else of the infrastructure or the data changes. The shop and the till stop for a few minutes
   and signed-in staff sign in again: rotate outside opening hours. After a failure it goes on where it stopped
   (`setup` waits until then; `azure password` gives the password that works). Your address changed since setup:
   `--allowed-address <cidr>`.
6. **Remove:** `zero7ctl azure teardown` deletes everything setup created (tag `zero7-setup`; the resource group
   stays) and the working folder; type `delete` to confirm. Remove the DNS records and the temporary role yourself:
   `az role assignment delete --assignee <principal-id> --role Owner --scope /subscriptions/<sub>/resourceGroups/<rg>`.
   The Key Vault stays soft-deleted for 90 days (purge protection); a new setup gets a new name.

Infrastructure as code instead: [`tofu/azure`](tofu/README.md) creates the same resources (keep it in sync with
`go/internal/azure/zero7.json`), then the add-ons and the overlay by hand as in
[`kubernetes/README.md`](kubernetes/README.md) and `zero7ctl deploy azure --tag <git-sha>`.

**Scaling:** the HorizontalPodAutoscalers of the services; the AKS cluster autoscaler adds nodes between 2 and 4
(size `Standard_D2s_v5`).

### 4. GCP (GKE, Zurich)

`tofu/gcp` provides GKE Autopilot, Cloud SQL, Cloud Storage (HMAC keys) and Secret Manager in europe-west6. Guides:
[`tofu/README.md`](tofu/README.md), then [`kubernetes/README.md`](kubernetes/README.md).

**Scaling:** the HorizontalPodAutoscalers of the services; GKE Autopilot adds and removes nodes itself (billed by
the pods' requests).

### 5. AWS (EKS, Zurich)

`tofu/aws` provides EKS Auto Mode, RDS, S3 (IAM role, no static keys) and Secrets Manager in eu-central-2. Guides:
[`tofu/README.md`](tofu/README.md), then [`kubernetes/README.md`](kubernetes/README.md).

**Scaling:** the HorizontalPodAutoscalers of the services; EKS Auto Mode (node pool `general-purpose`) adds and
removes nodes itself.

Options 3 to 5 (and option 2 beyond `openshift setup`) are rolled out by hand the same way, from a repository
checkout on an admin computer (`--root` points to a checkout elsewhere):

```bash
zero7ctl render <openshift|azure|gcp|aws> --tag <git-sha>     # check the manifests
zero7ctl capacity <openshift|azure|gcp|aws> --tag <git-sha>   # requests against a quota
zero7ctl deploy <openshift|azure|gcp|aws> --tag <git-sha>     # setup, migrations, apps
```

### 6. CI/CD (GitHub Actions)

The pipeline releases to the clusters of options 2 to 5 without access to their Kubernetes API:

1. Every push to `main` runs **CI**: lint, tests, image build, Trivy scan, signature and an end-to-end test on
   Docker Compose ([Continuous integration](#continuous-integration)). The images are tagged with the commit SHA.
2. The workflow **Release** (`.github/workflows/release.yml`, started by hand with target and commit SHA in the
   environment `release-<target>`; give it required reviewers to approve each release) checks the image signatures, renders the target with `zero7ctl gitops`
   and pushes it to the branch `gitops/<target>`.
3. Argo CD or Flux in the cluster applies it in the order of `zero7ctl deploy` (setup, migrations, apps).

A Git branch must not hold secrets, so GitOps needs the secrets in a vault (External Secrets): the cloud overlays
have it, OpenShift needs Vault or OpenBao. Setup: [`kubernetes/README.md`](kubernetes/README.md#gitops-argo-cd-or-flux).
A tag `vX.Y.Z` on a commit of `main` whose images CI signed publishes `zero7ctl` itself (workflow **zero7ctl
release**). There is no pipeline deploy for
option 1.

**Scaling:** as in the target cluster. A release never resets the number of pods: the Deployments with an autoscaler set no `replicas`,
so the autoscalers keep theirs.

### Signed images

Every deploy first checks the cosign signature of all six images against the project key built into `zero7ctl`
(`go/internal/deploy/cosign.pub`) and rolls out the verified digests, so a moved tag cannot slip in. cosign runs from
`PATH` or as its pinned container image. Images you built yourself on the host (`--registry local`, Compose only:
never pulled, not checked) skip it; `--skip-signature-check` turns the check off for other registries.

## Operations

- **Scaling and peak days:** each deployment option above names how it scales; [`docs/operations/load-and-scaling.md`](docs/operations/load-and-scaling.md) has the
  limits per service, the Compose autoscaler and the load test:

  ```bash
  zero7ctl loadtest --shop-url https://www.example.ch --api-url https://api.example.ch --rate 50 --duration 10m
  ```

- **Migrations:** `pnpm --filter @zero7/api migration:generate <name>` after changes to entities or custom fields;
  the services keep theirs in `src/migrations.ts` (locally: `pnpm db:migrate`). Deployments run all migrations in
  jobs before the apps.
- **Stock import:** `zero7ctl stock import` reads a stock file (CSV, one row per variant: GTIN, product,
  category, brand, age group, gender, season, size, colour, price, VAT, stock in the shop and in the storeroom,
  purchase price, minimum stock, supplier). Missing variants are created through the quick capture as drafts
  (matched by GTIN); opening stock is booked only for variants without stock bookings, so a repeated import changes
  nothing. It runs against a deployed stack (the API host routes `/admin-api` and `/inventory`) and reads the
  staff password from `ZERO7_ADMIN_PASSWORD`; `--dry-run` checks the file first. With `--update`, name,
  category, brand, age group, gender, season, price and VAT of existing variants follow the file as well (prices in
  every channel of the variant, including the shop; other facets set in the dashboard stay). Size and colour of an
  existing variant are not changed: a difference is reported. An export followed by `--update` changes nothing.

  ```bash
  export ZERO7_ADMIN_PASSWORD=...   # e.g. read -rs ZERO7_ADMIN_PASSWORD && export ZERO7_ADMIN_PASSWORD
  zero7ctl stock import --api-url https://api.example.ch --file stock.csv --dry-run
  zero7ctl stock import --api-url https://api.example.ch --file stock.csv
  zero7ctl stock import --api-url https://api.example.ch --file stock.csv --update --dry-run   # list the changes
  zero7ctl stock import --api-url https://api.example.ch --sample   # demo / test installations only
  ```

  `--sample` imports a built-in fictional stock (about 80 variants of brands from the store's assortment, invented
  articles, quantities and prices; codes with the in-store prefix 29). Brand and season values created by the
  import reach the shop channel with the next `pnpm db:populate`. Right after `db:populate` the API needs about
  30 s to see the new channel settings.

- **Cutover from before ADR-0008:** stock levels, purchase prices and minimum stock of an older installation are
  still in the commerce core after the upgrade. Before anything is sold on the new version, write them to a stock
  file, check it and import it: `zero7ctl stock export --api-url https://api.example.ch --file stock.csv`, then
  `zero7ctl stock import --api-url https://api.example.ch --file stock.csv`. Stock reserved for open orders is left out (the inventory service
  books sales when an order is placed); variants without a valid GTIN are reported and skipped. The old stock
  journal of the commerce core is kept read-only as `inventory_entry_archive` (history of earlier movements).
- **Staff users:** `zero7ctl user add` (menu: _Add a staff user_) asks for e-mail (the login), name and role and
  copies a generated password to the clipboard; with `--api-url` it works on a cluster (password of `superadmin` in
  `ZERO7_ADMIN_PASSWORD`). The same in the dashboard: _Settings → Administrators_. The roles come from the base data:
  `verkauf` (till), `lager` (stock, goods receipt, stocktake) and `filialleitung` (also registers, books, discounts
  above the limit). `zero7ctl user password <e-mail>` gives a user a new password (clipboard; paste it at once),
  `zero7ctl user remove <e-mail>` removes one (receipts keep the name).
- **Till:** a pasted pairing note works too (the till takes the code out of it; _Code kopieren_ copies the code
  alone). A new version of the till shows _Neu laden_ between sales only. Cash receipts show the amount handed over
  and the change.
- **Cash journal check:** the pos service verifies the hash chain on request (`/pos/journal/verify`).
- **Switching platform:** move the data (pg_dump, rclone), roll out the other overlay, change DNS
  ([`kubernetes/README.md`](kubernetes/README.md#switch-platform)).
- **Upgrades:** EKS moves one Kubernetes minor version per apply (`kubernetes_version` in `tofu/aws`). A PostgreSQL
  major upgrade (`postgres_major`) needs a snapshot first; local and Compose volumes of an older major version are
  not converted: dump and restore them (`pg_dumpall`) or start with an empty volume. Run one `zero7ctl deploy` at a
  time per cluster or host.

## Continuous integration

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) on every push to `main` and every pull
request:

| Job             | Checks                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `lint`          | Prettier, ESLint, TypeScript                                                                                           |
| `test`          | unit tests, build of all apps                                                                                          |
| `integration`   | services and messaging against PostgreSQL 19 and NATS; all commerce migrations on an empty DB                          |
| `go`            | `zero7ctl`: vet, race tests, release builds with the stack files, golangci-lint (Linux and Windows), govulncheck       |
| `manifests`     | all four overlays rendered and validated with kubeconform (incl. CRDs and OpenShift Routes); `tofu fmt` and `validate` |
| `security`      | gitleaks (full history), Trivy configuration scan, `pnpm audit`                                                        |
| `images`        | six images for amd64 and arm64 (native runners) built and scanned with Trivy (every fixable finding fails); read-only  |
| `e2e`           | the whole stack on Docker Compose via `zero7ctl deploy compose`, then a ZAP baseline scan                              |
| `publish`       | `main` only, after all jobs above: pushes the scanned images per architecture to GHCR by digest (SBOM, provenance)     |
| `publish-index` | joins both architectures into one index under `:<sha>` and signs it                                                    |
| `promote`       | moves `:latest` once every image of the commit is pushed, scanned and signed                                           |

Image signing needs two repository secrets: `COSIGN_PRIVATE_KEY` (the encrypted key from `cosign generate-key-pair`)
and `COSIGN_PASSWORD`; the public half is `go/internal/deploy/cosign.pub`. Signatures carry no entry in the public
Sigstore transparency log (`ci/cosign-signing-config.json`). To rotate the key, replace both secrets and the public key
in one change; images signed with the old key no longer verify.

A tag `v1.2.3` on a `main` commit whose images are published starts **zero7ctl release**
([`.github/workflows/cli-release.yml`](.github/workflows/cli-release.yml)): it checks the signed images of the commit,
builds `zero7ctl` for macOS, Linux and Windows (amd64, arm64) with the stack files and the commit built in, signs
`checksums.txt` with the same key (`checksums.txt.sigstore.json`) and publishes a GitHub release.

GitLab CI ([`ci/gitlab-ci.yml`](ci/gitlab-ci.yml)) is a fallback with the core checks: lint, tests, integration,
`zero7ctl` tests and golangci-lint, rendering of the four overlays, `tofu validate`, gitleaks, Trivy and `pnpm audit`,
image builds; on the default branch it pushes the images per architecture of the runner to the GitLab registry
(`:<sha>` and `:latest`) and signs them. Not there: the StatefulSet and GitOps variants, the multi-arch index, the
`zero7ctl` release and `e2e`. Versions
are pinned (actions by commit SHA, images by digest) and updated by hand; there is no Dependabot or Renovate.

## Security

See [`SECURITY.md`](.github/SECURITY.md). In short: no card data, Swiss regions only, secrets from the platform vault,
default-deny network policies, Pod Security `restricted`, non-root distroless images, server-side permission
checks, append-only journals.

## Design notes

Architecture decisions are in [`docs/adr/`](docs/adr):

| ADR                                                         | Decision                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------- |
| [0001](docs/adr/0001-modular-monolith-with-vendure.md)      | Vendure as commerce core (partly superseded by 0008)       |
| [0003](docs/adr/0003-migrations-instead-of-synchronize.md)  | Schema changes only through migrations                     |
| [0004](docs/adr/0004-money-in-rappen.md)                    | Money as integers in Rappen                                |
| [0006](docs/adr/0006-portability-with-kubernetes.md)        | Kubernetes and open standards, OpenTofu                    |
| [0007](docs/adr/0007-draft-and-release-through-channels.md) | Draft and release through Vendure channels                 |
| [0008](docs/adr/0008-microservices.md)                      | Services around the commerce core, NATS with outbox/inbox  |
| [0009](docs/adr/0009-card-and-twint-at-the-till.md)         | Card and TWINT at the till through Stripe                  |
| [0011](docs/adr/0011-fewer-moving-parts-queue-and-mail.md)  | Job queue in PostgreSQL and own account mails              |
| [0012](docs/adr/0012-books-of-the-till-as-neutral-csv.md)   | Books of the till as product-neutral CSV (supersedes 0010) |

Specifications: [`docs/spec/`](docs/spec).

## Limitations

- Till receipts are simplified receipts (Swiss VAT Ordinance Art. 57, up to CHF 400): above that a customer who needs
  a full invoice with name and address gets it from the commerce dashboard, not from the till.
- Docker Compose runs on one host: it scales up to that host's CPU, not beyond (see the load test reference).
- The stock import matches variants by GTIN only: rows need a valid manufacturer or own code.
- The books are exported, not sent: importing the CSV is a manual step per period in the bookkeeping software
  (ADR-0012).

## Development

### Local development

```bash
pnpm install
pnpm infra:up                      # PostgreSQL 19, S3 (SeaweedFS), NATS, Mailpit
for app in api inventory notification pos; do cp apps/$app/.env.example apps/$app/.env; done
cp apps/shop/.env.example apps/shop/.env.local
pnpm build                         # the services run from dist/
pnpm db:populate                   # commerce migrations + base data (CHF, VAT, roles, stock locations)
pnpm db:migrate                    # service migrations (one schema per service locally)
pnpm dev                           # all apps
```

The development services run as the compose project `zero7-dev` (before v1.1 `zero7`, now the name of the
single-host stack). Data of the old development project: `docker compose -p zero7 down --volumes` before the
first `zero7ctl compose setup` on the same computer.

| URL                               | What                                                                 |
| --------------------------------- | -------------------------------------------------------------------- |
| <http://localhost:3000/dashboard> | Vendure dashboard (sign in with `SUPERADMIN_*` from `apps/api/.env`) |
| <http://localhost:3001>           | Online shop                                                          |
| <http://localhost:3002>           | Till and stock app (sign in with a staff user of the API)            |
| <http://localhost:8025>           | Mailpit (all outgoing e-mail)                                        |

The services listen on 3003 (inventory), 3004 (notification) and 3005 (pos); the till's dev server forwards
`/admin-api`, `/inventory` and `/pos` so the session cookie stays same-origin.

### Checks

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
go -C go vet ./... && go -C go test -race ./...
```

Integration tests run when `ZERO7_IT_DATABASE_URL` (and for messaging `ZERO7_IT_NATS_URL`) are set.

| Path                                              | Content                                                              |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| `apps/api`                                        | Vendure commerce core, dashboard, worker; plugins in `src/plugins`   |
| `apps/inventory`, `apps/pos`, `apps/notification` | NestJS services (ADR-0008)                                           |
| `apps/shop`                                       | Next.js shop and website                                             |
| `apps/pos-app`                                    | Till and stock PWA                                                   |
| `packages/shared`                                 | Money, VAT, locales, GTIN                                            |
| `packages/contracts`                              | Versioned event contracts (zod)                                      |
| `packages/messaging`                              | Outbox, inbox, NATS JetStream                                        |
| `packages/service-kit`                            | Shared service runtime: settings, PostgreSQL, migrations, staff auth |
| `go/`                                             | `zero7ctl`: render, deploy, local stack, update, autoscale, stock    |
| `dockerfiles/`, `docker-compose/`                 | Images and the single-host stack                                     |
| `kubernetes/`, `tofu/`                            | Kustomize base/components/overlays, OpenTofu per cloud               |
| `ci/`, `lint/`, `docs/`                           | CI configuration, linter settings, ADRs, specs, operations           |

Conventions for contributors: [`CONTRIBUTING.md`](.github/CONTRIBUTING.md).

## License

[MIT](LICENSE)
