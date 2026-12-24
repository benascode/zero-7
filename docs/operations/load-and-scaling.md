# Load tests and scaling

zero-7 has to survive peak sales days (Black Friday, the weeks before Christmas, sale
starts announced by newsletter). This page describes how the stack scales and how to
check it with `zero7ctl loadtest` before such a day.

## How the stack scales

| Service                          | Kubernetes (HPA) | Compose (`zero7ctl compose autoscale`) | Notes                                     |
| -------------------------------- | ---------------- | -------------------------------------- | ----------------------------------------- |
| api                              | 2 – 10           | 1 – 4                                  | shop API, admin API, till                 |
| shop                             | 2 – 10           | 1 – 4                                  | server rendering                          |
| worker                           | 1 – 4            | 1 – 2                                  | search index, mails, event relay          |
| inventory                        | 2 – 6            | 1 – 3                                  |                                           |
| pos                              | 2 – 6            | 1 – 3                                  |                                           |
| notification                     | 2 – 4            | 1 – 2                                  | consumers share one durable NATS consumer |
| pos-app, Caddy, PostgreSQL, NATS | fixed            | fixed                                  | static files or stateful                  |

Both scale on CPU with a target of 70 %:

- **Kubernetes:** `HorizontalPodAutoscaler` per Deployment (`kubernetes/base/*/hpa.yml`),
  70 % of the CPU request. Scale-up may double the pods every 30 s; scale-down waits
  for 5 minutes of lower load and removes one pod per minute, so a short dip between two
  waves of a sale keeps warm pods. The Deployments set no `replicas`, so a rollout never
  resets the count chosen by the HPA. The cluster needs the metrics server (all managed
  offerings and OpenShift ship it).
- **Compose (single host):** `zero7ctl compose autoscale` measures `docker stats` every
  30 s and scales with `docker compose up --scale`. The target is 70 % **of one CPU core
  per replica**: Node.js runs JavaScript on one core per process, so a replica near 100 %
  is saturated whatever the size of the host. Same behaviour as the HPA: up at once,
  down one replica after 5 minutes of low load. Caddy resolves the service names every
  5 s (`dynamic a`) and balances with `least_conn`, so new replicas get traffic without a
  reload. `zero7ctl deploy compose` keeps the current replica counts, and a lock file
  (`docker-compose/.zero7.lock`) keeps deploys and the autoscaler from running
  `docker compose up` at the same time.

A single host stops scaling when its CPU cores are used up: more replicas then only
compete with PostgreSQL for the same cores. Plan the host size from a load test
(see below) or move to Kubernetes, where nodes are added by the cluster autoscaler.

### Run the compose autoscaler

```sh
sudo install -m 0644 /opt/zero-7/docker-compose/zero7-autoscale.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now zero7-autoscale
journalctl -u zero7-autoscale -f
```

The unit expects the stack under `/opt/zero-7` (a repository checkout, or a release set up
with `zero7ctl --root /opt/zero-7 compose setup`, which also writes the unit there), the
binary under `/usr/local/bin/zero7ctl` and the deploy user `zero7` in the `docker` group
(adjust the unit otherwise). On macOS (Docker Desktop) run `zero7ctl compose autoscale` in a
terminal while it is needed. On Windows there is no lock between the autoscaler and
`zero7ctl compose up`: stop the autoscaler before an update. Options: `--target-cpu`, `--interval`, `--scale-down-after`,
`--max api=6,shop=6`, `--once` (one measurement, for cron or a test).

## Load test

`zero7ctl loadtest` simulates customers. Visitors arrive at a fixed rate (open model, as
on a real sale day: a slow system collects visitors in flight instead of lowering the
load). Each visitor:

1. opens the shop home page in one of the four languages,
2. searches the catalogue (shop API),
3. opens a product (shop API),
4. with `--cart-share` (default 15 %): adds it to the cart and shows the cart.

The rate ramps up from 10 % to `--rate` over `--ramp`, then holds until `--duration`.
The run fails (exit code 1) when the p95 latency over all requests exceeds `--p95`
(default 800 ms), when more than `--max-error-rate` (default 1 %) of the requests fail,
or when visitors were dropped because `--max-in-flight` was reached.

```sh
# Staging, 50 visitors per second at the peak for 10 minutes
zero7ctl loadtest --shop-url https://www.staging.example.ch --api-url https://api.staging.example.ch \
  --rate 50 --ramp 2m --duration 10m

# Local compose stack (Caddy's local CA on *.localhost)
zero7ctl loadtest --shop-url https://www.localhost --api-url https://api.localhost \
  --connect-to 127.0.0.1:443 --insecure --rate 20 --duration 2m
```

Cart visits create active orders and use the session store. Run load tests against
staging or a local stack, never against production during opening hours. The catalogue
needs at least one enabled product in the shop channel. The load test comes from one address: the
rate limits per client address apply to it (Envoy Gateway 1200 requests per minute,
OpenShift routes 300 in 10 seconds); raise them on staging for the test.

### Reference result

Local compose stack on one VM with 4 vCPU and 16 GB, load generator on the same VM,
eight products, autoscaler running:

| Rate (visitors/s) | Requests/s | p95   | Errors | Result                   |
| ----------------- | ---------- | ----- | ------ | ------------------------ |
| 25                | 77         | 55 ms | 0      | pass, no scaling needed  |
| 40                | 126        | 78 ms | 0      | pass, api scaled 1 → 2   |
| 60                | 189        | 2.9 s | 1      | fail: host CPU saturated |

At 40 visitors/s Caddy spread the load evenly over both api replicas (32 % / 39 % CPU).
Each step shows its own p50/p95/p99 in the report; on this host the product detail and
cart queries are the first to slow down.

### Sizing a peak day

Rough rule: visitors per second at the peak ≈ expected sessions in the busiest hour ÷
3600 × 3 (traffic arrives in bursts after newsletters and social posts). Run the load
test at that rate plus 50 % on staging with production-sized nodes. The run must pass
and the HPAs must stay below their maximum.
