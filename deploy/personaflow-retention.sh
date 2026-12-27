#!/bin/sh
# Retenção de conteúdo no mesmo release que o worker usa agora.
# O caminho do release não fica fixo na unit: quando o worker mudava de release e o antigo era limpo, a retenção parava.
# Sem argumento é simulação; `--execute` redige e ainda exige PERSONAFLOW_RETENTION_EXECUTE=confirm.
set -eu
umask 077

falhar() {
  printf '{"event":"retention.failed","reason":"%s"}\n' "$1" >&2
  exit 1
}

[ -n "${META_INSTAGRAM_PILOT_ACCOUNT_ID:-}" ] || falhar 'Defina META_INSTAGRAM_PILOT_ACCOUNT_ID com o UUID da conta piloto.'

RELEASE=$(systemctl --user show --property=WorkingDirectory --value personaflow-worker.service) || falhar 'Release do worker não encontrado.'
case "$RELEASE" in
  /*) ;;
  *) falhar 'Release do worker não encontrado.' ;;
esac
[ -f "$RELEASE/node_modules/tsx/dist/cli.mjs" ] && [ -f "$RELEASE/src/jobs/retention.ts" ] || falhar 'Release do worker incompleto.'

cd "$RELEASE"
exec "$HOME/.local/bin/node" node_modules/tsx/dist/cli.mjs src/jobs/retention.ts --account-id "$META_INSTAGRAM_PILOT_ACCOUNT_ID" "$@"
