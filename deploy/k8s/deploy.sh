#!/usr/bin/env bash
# Rollout mit kubectl (ohne GitOps). Mit Argo CD/Flux ist dieses Skript nicht nötig:
# dort läuft die Migration automatisch als PreSync-Hook.
#
# Aufruf:  deploy/k8s/deploy.sh <overlay> <image-repo> <tag>
# Beispiel: deploy/k8s/deploy.sh azure registry.gitlab.com/fs167/zero-7 3f2a9c1
# Voraussetzung: kubectl-Kontext zeigt auf den richtigen Cluster, kustomize ist installiert.
set -euo pipefail
OVERLAY="${1:?Overlay: onprem | azure | gcp | aws}"
REPO="${2:?Image-Repository, z. B. registry.gitlab.com/fs167/zero-7}"
TAG="${3:?Image-Tag (Git-SHA)}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cp -r "$ROOT" "$WORK/k8s"
(
  cd "$WORK/k8s/overlays/$OVERLAY"
  kustomize edit set image \
    "zero7-api=$REPO/zero7-api:$TAG" \
    "zero7-shop=$REPO/zero7-shop:$TAG" \
    "zero7-pos=$REPO/zero7-pos:$TAG"
  kustomize build . > "$WORK/all.yaml"
)

APPS='app.kubernetes.io/component!=api,app.kubernetes.io/component!=worker,app.kubernetes.io/component!=shop,app.kubernetes.io/component!=pos'

echo "→ Namespace"
kubectl apply -f "$WORK/all.yaml" -l 'pod-security.kubernetes.io/enforce=restricted' --server-side

echo "→ Konfiguration, Secrets, Services, Migration (ohne App-Rollout)"
kubectl -n zero7 delete job zero7-migrate --ignore-not-found --wait
kubectl apply -f "$WORK/all.yaml" -l "$APPS" --server-side --force-conflicts

echo "→ Warte auf Migration"
kubectl -n zero7 wait --for=condition=complete job/zero7-migrate --timeout=600s

echo "→ Apps"
kubectl apply -f "$WORK/all.yaml" --server-side --force-conflicts
for d in zero7-api zero7-worker zero7-shop zero7-pos; do
  kubectl -n zero7 rollout status "deployment/$d" --timeout=300s
done
echo "Fertig: $OVERLAY @ $TAG"
