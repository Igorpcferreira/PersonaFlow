# Retenção de conteúdo

Implementado em 30/09/2026 para a conta piloto indicada explicitamente no comando. Os templates agendam somente uma simulação diária. Na VPS, desde 01/10/2026, o timer aponta para a redação efetiva (ver `STATUS.md`).

## Prazos e efeito

| Dado | Prazo | Ação | O que permanece |
| --- | --- | --- | --- |
| `Message.body` | 90 dias desde `receivedAt` | Define o corpo como `NULL` | IDs, direção, tipo e timestamps |
| `Conversation.note` | 90 dias desde `noteUpdatedAt` | Define nota e timestamp como `NULL` | conversa, estado e versão de organização |
| `DeliveryIntent.body` | 90 dias desde `createdAt` | Substitui o JSON por `{}` | identidade do ledger, status, deduplicação e timestamps |
| `InboundEvent.payload` | 7 dias desde `receivedAt`, após processamento | Define o payload como `NULL` | IDs externos, tipo, processamento e timestamps |

`noteUpdatedAt` é escrito somente quando o conteúdo da nota muda. A migração `202609300009_retention` preenche as notas já existentes com o momento em que ela é aplicada, de forma conservadora: nenhuma nota anterior é removida cedo.

O job usa `receivedAt` para conteúdo recebido, pois é o instante em que o PersonaFlow passou a reter o dado. Para não quebrar processamento tardio, ele limpa `InboundEvent.payload` somente quando `processedAt` já está preenchido. A conta do argumento deve ser idêntica a `META_INSTAGRAM_PILOT_ACCOUNT_ID`; não há varredura de todas as contas.

## Execução controlada

Com o PostgreSQL da implantação disponível, configure `META_INSTAGRAM_PILOT_ACCOUNT_ID` com o UUID exato da conta piloto e informe o mesmo UUID no comando. Sem `--execute`, o comando é somente uma simulação e imprime contagens sem alterar dados:

```powershell
npx tsx src/jobs/retention.ts --account-id <UUID-da-conta-piloto>
```

Depois de revisar a saída, a execução efetiva exige `--execute` e a variável de processo `PERSONAFLOW_RETENTION_EXECUTE=confirm`:

```powershell
$env:PERSONAFLOW_RETENTION_EXECUTE = 'confirm'
npx tsx src/jobs/retention.ts --account-id <UUID-da-conta-piloto> --execute
```

O job rejeita qualquer UUID diferente de `META_INSTAGRAM_PILOT_ACCOUNT_ID`. A saída contém somente ID interno da conta, modo e contagens de campos redigidos. Ela não inclui mensagem, nota, payload, token, URL ou segredo. Erros inesperados são reduzidos a `Falha de retenção.`.

## Agendamento e gate manual

As duas units chamam `~/.local/bin/personaflow-retention` (`deploy/personaflow-retention.sh`), que pergunta ao systemd qual é o diretório configurado no `personaflow-worker.service` e roda o job nesse release. A unit de retenção não guarda caminho de release: trocar o release do worker basta. Se o worker estiver parado, a retenção roda mesmo assim. Sem release, ou sem o `tsx` ou o job nele, falha com `retention.failed` e o motivo, sem tocar no banco.

Motivo: até 27/12/2026 a unit da VPS apontava para o checkout antigo. Web e worker passaram a rodar em releases próprios, o `node_modules` do checkout antigo foi removido em 14/12 e a retenção falhou com `MODULE_NOT_FOUND` a partir de 15/12.

### Publicar na VPS

Nenhum passo reinicia web, worker ou banco. A partir do checkout com esta versão:

1. Desligue o agendamento, inclusive para um reinício da VPS, e guarde as units atuais numa pasta nova:
   ```sh
   systemctl --user disable --now personaflow-retention.timer
   COPIA=~/backups/personaflow-units/$(date -u +%Y-%m-%dT%H%M%SZ)
   mkdir -p "$COPIA"
   cp -p ~/.config/systemd/user/personaflow-retention*.service "$COPIA"/
   echo "$COPIA"
   ```
2. Instale o script e as units:
   ```sh
   install -m 0700 deploy/personaflow-retention.sh ~/.local/bin/personaflow-retention
   for u in personaflow-retention personaflow-retention-execute; do
     install -m 0600 "deploy/$u.service.template" ~/.config/systemd/user/"$u.service"
   done
   systemctl --user daemon-reload
   ```
3. Rode só a simulação e confira `"dryRun":true` e as contagens:
   ```sh
   systemctl --user start personaflow-retention.service
   tail -n 1 ~/.local/state/personaflow/logs/retention.log
   ```
4. Com as contagens aprovadas, religue o agendamento: `systemctl --user enable --now personaflow-retention.timer`. O timer tem `Persistent=true`: se o horário das 03:17 UTC passou com ele parado, a redação roda logo ao religar.

Desfazer: desligue o timer (`disable --now`), copie de volta as duas units da pasta mais antiga desta publicação em `~/backups/personaflow-units/`, remova `~/.local/bin/personaflow-retention`, rode `systemctl --user daemon-reload` e religue o timer (`enable --now`). Isso desfaz a instalação, não a redação: conteúdo redigido só volta de um dump de `~/backups/personaflow/`.

Conferido na VPS em 01/10/2026: a simulação e seu timer foram instalados e ativados. Os templates em `deploy/` têm estas funções:

- `personaflow-retention.service.template` executa a simulação e grava somente a saída sanitizada em `~/.local/state/personaflow/logs/retention.log`;
- `personaflow-retention.timer.template` dispara essa simulação diariamente às 03:17, recuperando uma execução perdida depois de reinício;
- `personaflow-retention-execute.service.template` não tem timer e contém a confirmação de ambiente mais `--execute`. Depois de conferir a última simulação, a única forma prevista de iniciar a redação é `systemctl --user start personaflow-retention-execute.service`;
- `personaflow-retention.logrotate.conf.template` mantém o arquivo sanitizado por no máximo 30 dias, com compressão dos arquivos antigos.

Na VPS, a simulação executada em 01/10 registrou zero campos elegíveis e não apagou nada. A unit de redação efetiva não foi habilitada. `personaflow-retention.timer` está ativo às 03h17 UTC; `personaflow-logs.timer` roda às 03h23 UTC e usa um estado próprio para girar somente `retention.log`. A configuração passou em `logrotate -d` e na execução real, com arquivos `0600`. A rotação preexistente de web e worker permanece separada em `/etc/logrotate.d/personaflow-app`. Antes de afirmar que a política de 90 dias está cumprida, ainda é preciso decidir e validar a execução efetiva de redação de dados vencidos.

## Logs sanitizados

Não existe tabela persistente de logs no schema atual. Web, worker e retenção escrevem em arquivos privados `0600` na VPS. As regras de trinta dias estão instaladas, mas ainda falta observar uma rotação natural e auditar regularmente a sanitização de erros inesperados antes de declarar toda a retenção operacional comprovada.
